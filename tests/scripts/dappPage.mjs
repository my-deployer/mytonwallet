// The dApp of the in-app browser cases, a page over the providers the app injects. It prints what the wallet answers,
// and the guard checks the signatures, as a WebView may lack Ed25519.

import { Address, beginCell, Cell, contractAddress, loadStateInit } from '@ton/core';
import { verifyMessage } from 'ethers';
import { createHash, createPublicKey, verify } from 'node:crypto';

import { TEST_PAGE_END } from './testPageEnd.mjs';

// The app loads the manifest through its backend, so it can't come from the guard
const MANIFEST_URL = 'https://multisend.mywallet.io/mytonwallet-multisend-tonconnect-manifest.json';
const TONCONNECT_PROTOCOL_VERSION = 2;
const TON_PROOF_PREFIX = 'ton-proof-item-v2/';
const TON_CONNECT_PREFIX = 'ton-connect';
const SIGN_DATA_PREFIX = 'ton-connect/sign-data/';
const SIGNATURE_TAG = Buffer.from([0xff, 0xff]);
const TEXT_COMMENT_OP = 0;
// The DER header of an Ed25519 public key (RFC 8410), which Node takes no raw key without
const ED25519_KEY_HEADER = Buffer.from('302a300506032b6570032100', 'hex');
const PUBLIC_KEY_BYTES = 32;
const TESTNET_CHAIN_ID = '-3';
// The bits before the public key in a wallet's initial data: of v1 and v2, of v3 and v4, of W5 and of a Telegram wallet
const PUBLIC_KEY_OFFSETS = [32, 64, 65, 72];

// "Ask to connect" asks the wallet to connect, with `proof` also for a signed proof, and "Ask to restore" for the
// connection it has. "Ask to send" sends `amount` of nanoGRAM to `to`, a message for each pair when they repeat, and
// "Ask to sign text" signs `text`. With `message` the page is an EVM dApp that asks for accounts and a personal_sign.
export function renderDappPage(query) {
  const page = {
    manifestUrl: query.get('manifest') ?? MANIFEST_URL,
    protocolVersion: TONCONNECT_PROTOCOL_VERSION,
    hasProof: query.has('proof'),
    text: query.get('text') ?? undefined,
    message: query.get('message') ?? undefined,
  };

  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>dApp page</title>
<style>body{font:20px system-ui;margin:24px}button{display:block;width:100%;margin-bottom:24px;padding:32px 16px;font:28px system-ui}pre{white-space:pre-wrap;word-break:break-all}</style>
<body hidden>
${renderButtons(page)}
<pre id="answer"></pre>
<pre id="check"></pre>
<script>
const request = ${escapeScript(JSON.stringify(buildTransferRequest(query)))};
const page = ${escapeScript(JSON.stringify(page))};
(${runDappPage.toString()})(request, page);
</script>
${TEST_PAGE_END}`;
}

/**
 * Checks what the page got from the wallet for `ask`, and returns the lines the page prints: `wallet: <address>` for a
 * connection, and `proof: valid` or `signature: valid` for what the wallet signed, else `invalid` with the reason.
 */
export function checkDappAnswer({ ask, ...params }) {
  switch (ask) {
    case 'connect':
    case 'restore':
      return checkConnection(params);
    case 'sign':
      return [describeCheck('signature', () => checkTextSignature(params))];
    case 'accounts':
      return [`wallet: ${params.answer[0]}`];
    case 'evm-sign':
      return [describeCheck('signature', () => checkEvmSignature(params))];
    default:
      return [];
  }
}

function renderButtons({ text, message }) {
  const buttons = message === undefined
    ? [['connect', 'Ask to connect'], ['send', 'Ask to send'], ['restore', 'Ask to restore']]
    : [['accounts', 'Ask for EVM accounts'], ['evm-sign', 'Ask to sign EVM message']];
  if (text !== undefined) buttons.push(['sign', 'Ask to sign text']);

  return buttons.map(([id, label]) => `<button id="${id}" type="button">${label}</button>`).join('\n');
}

function buildTransferRequest(query) {
  const amounts = query.getAll('amount');
  const comment = query.get('comment');
  const payload = comment === null ? undefined : buildCommentPayload(comment);

  return {
    messages: query.getAll('to').map((address, index) => ({ address, amount: amounts[index] ?? '0', payload })),
    network: query.get('network') ?? undefined,
    from: query.get('from') ?? undefined,
    valid_until: query.has('validUntil') ? Number(query.get('validUntil')) : undefined,
  };
}

function buildCommentPayload(comment) {
  return beginCell().storeUint(TEXT_COMMENT_OP, 32).storeStringTail(comment).endCell().toBoc().toString('base64');
}

// Runs in the page, so it can use nothing of this module
function runDappPage(request, page) {
  const answerElement = document.getElementById('answer');
  const checkElement = document.getElementById('check');
  const proofPayload = String(Math.random());
  let wallet;
  let evmAddress;

  bind('connect', async () => {
    const items = [{ name: 'ton_addr' }];
    if (page.hasProof) items.push({ name: 'ton_proof', payload: proofPayload });

    return keepWallet(await getBridge().connect(page.protocolVersion, { manifestUrl: page.manifestUrl, items }));
  });
  bind('restore', async () => keepWallet(await getBridge().restoreConnection()));
  bind('send', () => sendRequest('sendTransaction', request));
  bind('sign', () => {
    if (!wallet) throw new Error('connect or restore first, as the check needs the wallet');
    return sendRequest('signData', { type: 'text', text: page.text });
  });
  bind('accounts', async () => {
    const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
    // The provider answers a declined request with no accounts rather than with an error
    if (!accounts.length) throw new Error('no accounts');
    evmAddress = accounts[0];
    return accounts;
  });
  bind('evm-sign', () => {
    const hex = [...new TextEncoder().encode(page.message)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    return window.ethereum.request({ method: 'personal_sign', params: [`0x${hex}`, evmAddress] });
  });

  function bind(ask, getAnswer) {
    document.getElementById(ask)?.addEventListener('click', async () => {
      answerElement.textContent = `${ask}: waiting`;
      checkElement.textContent = '';
      try {
        const answer = await getAnswer();
        const failure = answer?.error ?? (answer?.event === 'connect_error' ? answer.payload : undefined);
        if (!failure) checkElement.textContent = await check(ask, answer);
        answerElement.textContent = `${ask}: ${failure ? `error ${JSON.stringify(failure)}` : 'done'}`;
      } catch (err) {
        answerElement.textContent = `${ask}: error ${err?.message ?? JSON.stringify(err)}`;
      }
    });
  }

  function getBridge() {
    return (window.mytonwallet ?? window.gramwallet).tonconnect;
  }

  function sendRequest(method, params) {
    return getBridge().send({ id: String(Date.now()), method, params: [JSON.stringify(params)] });
  }

  function keepWallet(answer) {
    wallet = answer.payload?.items?.find(({ name }) => name === 'ton_addr');
    return answer;
  }

  async function check(ask, answer) {
    const response = await fetch('/dapp-page/check', {
      method: 'POST',
      body: JSON.stringify({
        ask, answer, wallet, evmAddress, proofPayload, hasProof: page.hasProof, domain: location.host, text: page.text,
        message: page.message,
      }),
    });
    return (await response.json()).join('\n');
  }
}

function checkConnection({ answer, wallet, hasProof, domain, proofPayload }) {
  const address = Address.parse(wallet.address).toString({
    bounceable: false, testOnly: wallet.network === TESTNET_CHAIN_ID,
  });
  const lines = [`wallet: ${address}`];
  // A restored connection carries no proof
  if (hasProof && answer.payload.items.some(({ name }) => name === 'ton_proof')) {
    lines.push(describeCheck('proof', () => checkProof({ answer, wallet, domain, proofPayload })));
  }
  return lines;
}

function describeCheck(name, check) {
  try {
    const reason = check();
    return `${name}: ${reason ? `invalid, ${reason}` : 'valid'}`;
  } catch (err) {
    return `${name}: invalid, ${err.message}`;
  }
}

// https://docs.ton.org/develop/dapps/ton-connect/sign#checking-ton_proof-on-server-side
function checkProof({ answer, wallet, domain, proofPayload }) {
  const { proof } = answer.payload.items.find(({ name }) => name === 'ton_proof');
  if (proof.payload !== proofPayload) return 'another payload';
  if (proof.domain.value !== domain) return `the domain ${proof.domain.value}`;

  const message = Buffer.concat([
    Buffer.from(TON_PROOF_PREFIX),
    packAddress(wallet.address),
    packUint32(Buffer.byteLength(domain), true),
    Buffer.from(domain),
    packUint64(proof.timestamp, true),
    Buffer.from(proofPayload),
  ]);
  const digest = sha256(Buffer.concat([SIGNATURE_TAG, Buffer.from(TON_CONNECT_PREFIX), sha256(message)]));

  return checkTonSignature(digest, proof.signature, wallet);
}

// https://docs.tonconsole.com/academy/sign-data#for-text-and-binary
function checkTextSignature({ answer, wallet, domain, text }) {
  const { signature, address, timestamp, domain: signedDomain, payload } = answer.result;
  if (payload.text !== text) return 'another text';
  if (signedDomain !== domain) return `the domain ${signedDomain}`;
  if (!Address.parse(address).equals(Address.parse(wallet.address))) return 'another wallet';

  const digest = sha256(Buffer.concat([
    SIGNATURE_TAG,
    Buffer.from(SIGN_DATA_PREFIX),
    packAddress(wallet.address),
    packUint32(Buffer.byteLength(domain)),
    Buffer.from(domain),
    packUint64(timestamp),
    Buffer.from('txt'),
    packUint32(Buffer.byteLength(text)),
    Buffer.from(text),
  ]));

  return checkTonSignature(digest, signature, wallet);
}

function checkEvmSignature({ answer, evmAddress, message }) {
  const signer = verifyMessage(message, answer);
  return signer.toLowerCase() === evmAddress.toLowerCase() ? undefined : `signed by ${signer}`;
}

// The key counts only as the one of the wallet's own initial state, whose hash is the address
function checkTonSignature(digest, signature, { address, publicKey, walletStateInit }) {
  const parsedAddress = Address.parse(address);
  const stateInit = loadStateInit(Cell.fromBase64(walletStateInit).beginParse());
  if (!contractAddress(parsedAddress.workChain, stateInit).equals(parsedAddress)) return 'the state of another wallet';

  const key = Buffer.from(publicKey, 'hex');
  const isOwnKey = PUBLIC_KEY_OFFSETS.some((offset) => {
    const data = stateInit.data.beginParse();
    return data.remainingBits >= offset + PUBLIC_KEY_BYTES * 8
      && data.skip(offset).loadBuffer(PUBLIC_KEY_BYTES).equals(key);
  });
  if (!isOwnKey) return 'the key of another wallet';

  const keyObject = createPublicKey({ key: Buffer.concat([ED25519_KEY_HEADER, key]), format: 'der', type: 'spki' });
  return verify(undefined, digest, keyObject, Buffer.from(signature, 'base64')) ? undefined : 'a wrong signature';
}

function packAddress(address) {
  const { workChain, hash } = Address.parse(address);
  const packedWorkChain = Buffer.alloc(4);
  packedWorkChain.writeInt32BE(workChain);
  return Buffer.concat([packedWorkChain, hash]);
}

function packUint32(value, isLittleEndian) {
  const buffer = Buffer.alloc(4);
  if (isLittleEndian) buffer.writeUInt32LE(value);
  else buffer.writeUInt32BE(value);
  return buffer;
}

function packUint64(value, isLittleEndian) {
  const buffer = Buffer.alloc(8);
  if (isLittleEndian) buffer.writeBigUInt64LE(BigInt(value));
  else buffer.writeBigUInt64BE(BigInt(value));
  return buffer;
}

function sha256(data) {
  return createHash('sha256').update(data).digest();
}

// A script ends at the first closing tag, even within a string
function escapeScript(json) {
  return json.replaceAll('<', '\\u003c');
}
