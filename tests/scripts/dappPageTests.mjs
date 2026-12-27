import { Address, beginCell, Cell, storeStateInit } from '@ton/core';
import { keyPairFromSeed, sign } from '@ton/crypto';
import { WalletContractV2R2, WalletContractV4, WalletContractV5R1 } from '@ton/ton';
import { Wallet } from 'ethers';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import { checkDappAnswer, renderDappPage } from './dappPage.mjs';

const DOMAIN = '127.0.0.1:8790';
const TIMESTAMP = 1795003000;
const TEXT = 'hello-dapp';
const PROOF_PAYLOAD = 'payload-of-this-page';
const KEYS = keyPairFromSeed(Buffer.alloc(32, 1));
const OTHER_KEYS = keyPairFromSeed(Buffer.alloc(32, 2));
const EVM_WALLET = new Wallet(`0x${'11'.repeat(32)}`);

describe('renderDappPage', () => {
  it('asks for a transfer of each amount to its address', () => {
    const request = readRequest('to=EQone&amount=1&to=EQtwo&amount=2');

    assert.deepEqual(request, { messages: [{ address: 'EQone', amount: '1' }, { address: 'EQtwo', amount: '2' }] });
  });

  it('puts the comment, the network, the sender and the expiry into the transfer', () => {
    const request = readRequest('to=EQone&amount=1&comment=hello&network=-3&from=EQsender&validUntil=1');

    const comment = Cell.fromBase64(request.messages[0].payload).beginParse();
    assert.equal(comment.loadUint(32), 0);
    assert.equal(comment.loadStringTail(), 'hello');
    assert.equal(request.network, '-3');
    assert.equal(request.from, 'EQsender');
    assert.equal(request.valid_until, 1);
  });

  it('offers only the requests its query asks for', () => {
    assert.deepEqual(readButtons('to=EQone&amount=1'), ['Ask to connect', 'Ask to send', 'Ask to restore']);
    assert.deepEqual(
      readButtons('text=hello'), ['Ask to connect', 'Ask to send', 'Ask to restore', 'Ask to sign text'],
    );
    assert.deepEqual(readButtons('message=hello'), ['Ask for EVM accounts', 'Ask to sign EVM message']);
  });

  it('keeps a text of the query inside its script', () => {
    const page = renderDappPage(new URLSearchParams({ text: '</script><b>' }));

    assert.equal(page.split('</script>').length, 2);
  });
});

for (const [version, Contract] of [['v2', WalletContractV2R2], ['v4', WalletContractV4], ['W5', WalletContractV5R1]]) {
  describe(`checkDappAnswer of a ${version} wallet`, () => {
    const wallet = buildWallet(Contract, KEYS);
    const otherWallet = buildWallet(Contract, OTHER_KEYS);

    it('names the connected wallet and accepts its proof', () => {
      assert.deepEqual(checkDappAnswer(buildConnection({ wallet })), [
        `wallet: ${Address.parse(wallet.address).toString({ bounceable: false })}`, 'proof: valid',
      ]);
    });

    it('names a testnet wallet by its testnet address', () => {
      const [line] = checkDappAnswer(buildConnection({ wallet: { ...wallet, network: '-3' } }));

      assert.match(line, /^wallet: 0Q/);
    });

    it('refuses a proof of another payload, domain, wallet or key', () => {
      const cases = [
        [{ signedPayload: 'payload-of-another-page' }, 'another payload'],
        [{ signedDomain: 'example.com' }, 'the domain example.com'],
        [{ signedAddress: otherWallet.address }, 'a wrong signature'],
        [{ keys: OTHER_KEYS }, 'a wrong signature'],
        [{ keys: OTHER_KEYS, wallet: { ...wallet, publicKey: otherWallet.publicKey } }, 'the key of another wallet'],
        [{ keys: OTHER_KEYS, wallet: { ...otherWallet, address: wallet.address } }, 'the state of another wallet'],
      ];
      for (const [change, reason] of cases) {
        assert.equal(checkDappAnswer(buildConnection({ wallet, ...change }))[1], `proof: invalid, ${reason}`);
      }
    });

    it('accepts the signature of the text', () => {
      assert.deepEqual(checkDappAnswer(buildSignedText({ wallet })), ['signature: valid']);
    });

    it('refuses a signature of another text, domain, wallet or key', () => {
      const cases = [
        [{ signedText: 'bye-dapp' }, 'another text'],
        [{ signedDomain: 'example.com' }, 'the domain example.com'],
        [{ signedAddress: otherWallet.address }, 'another wallet'],
        [{ keys: OTHER_KEYS }, 'a wrong signature'],
      ];
      for (const [change, reason] of cases) {
        assert.deepEqual(checkDappAnswer(buildSignedText({ wallet, ...change })), [`signature: invalid, ${reason}`]);
      }
    });
  });
}

describe('checkDappAnswer of an EVM wallet', () => {
  it('accepts only the signature that the connected address made of the message', async () => {
    const params = { ask: 'evm-sign', message: TEXT, evmAddress: EVM_WALLET.address.toLowerCase() };

    const [valid] = checkDappAnswer({ ...params, answer: await EVM_WALLET.signMessage(TEXT) });
    const [invalid] = checkDappAnswer({ ...params, answer: await EVM_WALLET.signMessage('bye-dapp') });

    assert.equal(valid, 'signature: valid');
    assert.match(invalid, /^signature: invalid, signed by 0x/);
  });
});

function readRequest(query) {
  const page = renderDappPage(new URLSearchParams(query));
  return JSON.parse(page.match(/const request = (.*);/)[1]);
}

function readButtons(query) {
  const page = renderDappPage(new URLSearchParams(query));
  return [...page.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(([, label]) => label);
}

function buildWallet(Contract, { publicKey }) {
  const { address, init } = Contract.create({ workchain: 0, publicKey });
  return {
    address: address.toRawString(),
    publicKey: publicKey.toString('hex'),
    walletStateInit: beginCell().store(storeStateInit(init)).endCell().toBoc().toString('base64'),
  };
}

function buildConnection({
  wallet, keys = KEYS, signedPayload = PROOF_PAYLOAD, signedDomain = DOMAIN, signedAddress = wallet.address,
}) {
  const message = Buffer.concat([
    Buffer.from('ton-proof-item-v2/'), packAddress(signedAddress), pack('writeUInt32LE', 4, signedDomain.length),
    Buffer.from(signedDomain), pack('writeBigUInt64LE', 8, BigInt(TIMESTAMP)), Buffer.from(signedPayload),
  ]);
  const digest = sha256(Buffer.concat([Buffer.from('ffff', 'hex'), Buffer.from('ton-connect'), sha256(message)]));
  const proof = {
    timestamp: TIMESTAMP,
    domain: { lengthBytes: signedDomain.length, value: signedDomain },
    payload: signedPayload,
    signature: sign(digest, keys.secretKey).toString('base64'),
  };

  return {
    ask: 'connect',
    answer: { event: 'connect', payload: { items: [{ name: 'ton_addr', ...wallet }, { name: 'ton_proof', proof }] } },
    wallet,
    hasProof: true,
    domain: DOMAIN,
    proofPayload: PROOF_PAYLOAD,
  };
}

function buildSignedText({
  wallet, keys = KEYS, signedText = TEXT, signedDomain = DOMAIN, signedAddress = wallet.address,
}) {
  const digest = sha256(Buffer.concat([
    Buffer.from('ffff', 'hex'), Buffer.from('ton-connect/sign-data/'), packAddress(signedAddress),
    pack('writeUInt32BE', 4, signedDomain.length), Buffer.from(signedDomain),
    pack('writeBigUInt64BE', 8, BigInt(TIMESTAMP)), Buffer.from('txt'), pack('writeUInt32BE', 4, signedText.length),
    Buffer.from(signedText),
  ]));

  return {
    ask: 'sign',
    answer: {
      result: {
        signature: sign(digest, keys.secretKey).toString('base64'),
        address: signedAddress,
        timestamp: TIMESTAMP,
        domain: signedDomain,
        payload: { type: 'text', text: signedText },
      },
    },
    wallet,
    domain: DOMAIN,
    text: TEXT,
  };
}

function packAddress(address) {
  const { workChain, hash } = Address.parse(address);
  return Buffer.concat([pack('writeInt32BE', 4, workChain), hash]);
}

function pack(method, size, value) {
  const buffer = Buffer.alloc(size);
  buffer[method](value);
  return buffer;
}

function sha256(data) {
  return createHash('sha256').update(data).digest();
}
