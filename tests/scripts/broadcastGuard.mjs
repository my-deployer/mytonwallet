import { getBase58Decoder, getBase58Encoder } from '@solana/kit';
import { Transaction as BtcTransaction } from '@scure/btc-signer';
import { Address, Cell, loadMessage, loadMessageRelaxed } from '@ton/core';
import { keccak256, Transaction as EvmTransaction } from 'ethers';
import yaml from 'js-yaml';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';

import { getAddonBuildConfigs } from './addonBuildConfigs.mjs';
import { renderCallingFrame, renderCallingPage } from './callingPage.mjs';
import { checkDappAnswer, renderDappPage } from './dappPage.mjs';
import {
  buildEvmChainKey, getPassEvmPolicy, readEvmAddress, readEvmSpend,
} from './evmPass.mjs';
import { TEST_PAGE_END } from './testPageEnd.mjs';
import { renderLinkPage } from './linkPage.mjs';
import {
  acceptWebSocket, createTransportFixtureRewriter, getIsTransportUpgrade, isValidTransportFixture, relayTransportSocket,
} from './transportSocket.mjs';
import { readUnits } from './passLimits.mjs';
import {
  getPassSolanaPolicy, readSolanaAddress, readSolanaFeePayer, readSolanaSpend, readSolanaTransfer,
} from './solanaPass.mjs';

const HOST = '127.0.0.1';
const CONTROL_PORT = 8790;
// Moves every port of a guard started from the command line, for a second guard on one machine
const PORT_OFFSET = Number(process.env.BROADCAST_GUARD_PORT_OFFSET || 0);
const ZERO_DIGEST = `0x${'0'.repeat(64)}`;
// The app also reports sessions and install attribution to this backend, so a test run must never reach production
const DEFAULT_BACKEND_URL = 'https://api-beta.mytonwallet.org';
// The app's bundle is built as production, and the backend counts a client that says so as a user
const TEST_APP_ENV = 'e2e';
const DEFAULT_UPSTREAMS = getDefaultUpstreams(process.env);
const TON_SEND_METHODS = new Set(['sendBoc', 'sendBocReturnHash', 'sendBocReturnHashNoError']);
const TON_SEND_PATH = /\/api\/v2\/sendBoc|\/api\/v3\/message$|\/v2\/blockchain\/message$/i;
// Any other path that names a send is refused on every host, whatever its form or method
const SEND_LIKE_PATH = /send|broadcast|submit|\/message$/i;
const TRON_SEND_PATH = /\/wallet\/broadcasttransaction$/i;
const RPC_CHAINS = new Set(['ton', 'tron', 'solana', 'evm', 'utxo']);
// The app counts these sockets as connected only once the host answers a subscription, so one held silent leaves the
// app polling as if it had failed
const HELD_SOCKET_CHAINS = new Set([...RPC_CHAINS, 'backend']);
// The app never sends hex, so a hex broadcast is refused rather than decoded
const TRON_HEX_SEND_PATH = /\/wallet\/broadcasthex$/i;
// Blockbook also takes `GET /api/v2/sendtx/<hex>`, which the app never uses, so that form is refused
const UTXO_SEND_PATH = /\/api\/v2\/sendtx$/i;
const UTXO_GET_SEND_PATH = /\/api\/(v\d+\/)?sendtx\//i;
const JETTON_TRANSFER_OP = 0x0f8a7ea5;
const JETTON_BURN_OP = 0x595f07bc;
// The pTON wallet of the STON.fi v1 router (code hash `stonPtonWallet` in `src/api/chains/ton/constants.ts`). A swap
// from TON there, also one routed by another DEX, sends it a jetton transfer of nanotons. The wallet holds no pTON of
// the sender, so the transfer spends no more than the message value, which the TON limit already counts.
const STON_V1_PTON_WALLETS = new Set(['0:1150b518b2626ad51899f98887f8824b70065456455f7fe2813f012699a4061f']);
const TEXT_COMMENT_OP = 0;
const ENCRYPTED_COMMENT_OP = 0x2167da4b;
const W5_SIGNED_EXTERNAL_OP = 0x7369676e;
const W5_SEND_MESSAGE_ACTION = 0x0ec3c86d;
const RESERVE_KEY_OPCODE = 0x5253564b;
// A `reserveKeyRecords` fixture builds its answer, so it takes only what picks the request and the `matched` that
// `GET /fixtures` gives back
const RESERVE_KEY_FIXTURE_FIELDS = new Set(['chain', 'method', 'path', 'reserveKeyRecords', 'matched']);
const RPC_FIXTURE_FIELDS = new Set(['chain', 'method', 'path', 'mode', 'rpcMethod', 'rpcParams', 'result', 'matched']);
const WALLET_SIGNATURE_BITS = 512;
// Paying fees apart and ignoring errors; modes 32, 64 and 128 move value or destroy the wallet beyond the message
const PASSABLE_SEND_MODES = 0b11;
const DIESEL_SEND_PATH = /\/diesel(\/w5)?\/sendBoc$/i;
const SWAP_ESTIMATE_PATH = /^\/swap\/estimate$/i;
// The TON routers a case may pin its swaps to; the backend prices a pinned estimate on that router alone
const SWAP_ROUTERS = new Set(['dedust-router-v2', 'omniston']);
// Relayed sends the guard cannot answer convincingly, so they are recorded and refused instead of reaching the chain
const BLOCKED_BACKEND_PATHS = [
  { path: /\/diesel\/solana\/signAndSend$/, chain: 'solana' },
  { path: /\/diesel\/evm\/send$/, chain: 'evm' },
];
// Any other backend POST is refused, so a new endpoint that relays a signed action, like `/swap/execute`, fails closed.
// A swap route's estimate is a quote; its start opens a long operation, so that one stays refused
const BACKEND_POST_READS = new RegExp('^/(?:' + [
  'account-config',
  'accountStates',
  'assets',
  'attribution/[\\w-]+',
  'diesel(?:/\\w+)?/estimate',
  'diesel/evm/status',
  'hyperliquid/info',
  'nfts/report',
  'notifications/[\\w/-]+',
  'onramp-url',
  'perps/(?:activities|enrichActivities|assets?|asset/chart|positions|position/open|(?:[\\w-]+/)*(?:build|estimate))',
  'prices/[\\w:-]+(?:/[\\w:-]+)*',
  'staking/[\\w:-]+(?:/[\\w:-]+)*',
  'swap/(?:assets|pairs|estimate(?:/start)?|route/estimate|buildTransaction|cex/validate-address|history/[\\w:-]+(?:/[\\w:-]+)*|layerzero/[\\w:-]+/[\\w:-]+/refresh)',
  'v2/perps/position/estimate',
].join('|') + ')$');
// Of those reads, the ones the backend keeps as real users' data: install attribution, push subscriptions, NFT
// reports and openings of Trade. `shouldRefuseBackendWrites` refuses them too, so a run against production adds none
const BACKEND_KEPT_POSTS = /^\/(?:attribution\/[\w-]+|notifications\/[\w/-]+|nfts\/report|swap\/estimate\/start)$/;
// The backend opens a real order at the exchange for the build of a CEX swap, so only the build of a DEX quote is a read
const SWAP_BUILD_PATH = /^\/swap\/buildTransaction$/;
// The app asks for the recap and reports its wallets by itself and repeats a refused request, so these are refused
// without a record
const UNPROMPTED_POSTS = /^\/(?:year-recap\/\d+|analytics\/wallet-events)$/;
// The Hyperliquid socket also takes signed `post` actions, which place orders, so only these pass
const HYPERLIQUID_SOCKET_METHODS = new Set(['subscribe', 'unsubscribe', 'ping']);
const HYPERLIQUID_SOCKET_PATH = /^\/ws\/?(?:\?|$)/;
const BLOCKED_RPC_METHODS = { evm: new Set(['wallet_sendPreparedCalls', 'eth_sendUserOperation']) };
// Unknown send-like methods, such as `eth_sendBundle`, are refused rather than forwarded
const RPC_SEND_LIKE_METHOD = /send|broadcast|submit/i;
const SOLANA_SIGNATURE_END = 65;
const SOLANA_COMMITMENTS = new Set(['processed', 'confirmed', 'finalized']);
const RPC_SEND_METHODS = { ton: TON_SEND_METHODS, evm: new Set(['eth_sendRawTransaction']), solana: new Set(['sendTransaction']) };
const SEND_PATHS = {
  ton: TON_SEND_PATH, tron: new RegExp(`${TRON_SEND_PATH.source}|${TRON_HEX_SEND_PATH.source}`, 'i'), utxo: UTXO_SEND_PATH,
};
const BLOCKED_ERROR = 'Blocked by the broadcast guard';
const FAILED_ERROR = 'Failed by the broadcast guard';
const FAILURE_MODES = new Set(['offline', 'error', 'expired', 'seqno', 'refused', 'slow']);
// The longest delay `setTimeout` keeps; a longer one fires at once
const MAX_TIMER_MS = 2 ** 31 - 1;
// A case killed before its `onFlowComplete` leaves its failure behind, so each one lapses on its own
const DEFAULT_FAILURE_TTL_MS = 15 * 60 * 1000;
const failedAnswers = new WeakSet();
const DROPPED_FAILURE_MODES = new Set(['offline', 'error', 'expired', 'seqno', 'refused']);
// Toncenter's answer to an external message whose `valid_until` has passed, as a wrong device clock signs it
const EXPIRED_ANSWER = {
  ok: false,
  error: 'LITE_SERVER_UNKNOWN: cannot apply external message to current state : External message was not accepted\n'
    + 'Cannot run message on account: inbound external message rejected by transaction:\n'
    + 'exitcode=136, steps=27, gas_used=0',
  code: 500,
};
// Toncenter's answer to an external message whose seqno another transaction of the wallet has already taken
const SEQNO_ANSWER = {
  ok: false,
  error: EXPIRED_ANSWER.error.replace('exitcode=136', 'exitcode=33'),
  code: 500,
};
// A library fixture is read from the first of these files that exists
const FIXTURE_FILE_EXTENSIONS = ['.yaml', '.json'];
const HOP_BY_HOP_HEADERS = new Set([
  'host', 'connection', 'content-length', 'content-encoding', 'transfer-encoding', 'accept-encoding', 'keep-alive',
]);
const BODYLESS_METHODS = new Set(['GET', 'HEAD']);
// A web E2E context's cookie, which tells its transport socket apart, as no Playwright route reaches the app's worker
const SCOPE_COOKIE = 'broadcast_guard_scope';
const SCOPE_PATTERN = /^[\w-]{1,64}$/;
const JSON_HEADERS = { 'content-type': 'application/json', 'access-control-allow-origin': '*' };
const EMULATION_WAIT_MS = 20000;
// Enough for every path a run reads, such as each token's chart, while a single big answer stays out
const MAX_KEPT_READS_BYTES = 50_000_000;
const MAX_KEPT_READ_BYTES = 2_000_000;
// A full run subscribes hundreds of times, and its snapshots and pushes go into the uploaded diagnostics
const MAX_TRANSPORT_LOG_BYTES = 50_000_000;
// Engine.io's ping and pong
const TRANSPORT_HEARTBEATS = new Set(['2', '3']);
// Parallel test cases read the same wallet at once and trip the upstreams' rate limits
const RATE_LIMIT_RETRIES = 3;
const RATE_LIMIT_MAX_WAIT_MS = 4000;
// The case waits up to `EMULATION_WAIT_MS` for the verdict, so an emulation outlasts a longer rate limit burst than a read,
// while all its waits still fit in that window
const EMULATION_RATE_LIMIT_RETRIES = 4;
// Only a local test app gets CORS from the guard; any other page keeps the upstream's own policy
const LOCAL_ORIGIN_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
// The upstream's expose list stays, so the app reads headers such as `X-Snapshot-At`
const REPLACED_CORS_HEADERS = new Set(['access-control-allow-origin', 'access-control-allow-credentials']);
const EMULATION_PATH = '/api/emulate/v1/emulateTrace';
const BACKEND_CONFIG_PATH = /^\/utils\/get-config$/i;
// Features the backend turns on by name; their cases run whether or not it has done so
const CLIENT_FEATURES = ['dappShortcuts', 'ledgerChains', 'mobileStoreLinks'];
// The backend closes swaps by region through these flags; Android reads `isLimited`, iOS the pair.
// An iOS build that is sent `restrictedFeatures` reads that list instead of both flags.
const openFeatures = (config) => ({
  ...config,
  enabledFeatures: [...new Set([
    ...(Array.isArray(config.enabledFeatures) ? config.enabledFeatures : []), ...CLIENT_FEATURES,
  ])],
  isLimited: false,
  isSwapAndOnRampLimited: false,
  ...('restrictedFeatures' in config && { restrictedFeatures: [] }),
});
// Parallel cases reading the same wallet share one upstream answer instead of tripping its rate limit
const DEFAULT_READ_CACHE_MS = 2000;
// Emulations and estimates depend on the payload and the current chain state, so they are never shared
const UNCACHED_READ = /emulat|simulat|estimat/i;
// Toncenter v3 reads carry a unique `_` to defeat the WebView cache
const READ_CACHE_IGNORED_PARAMS = ['_'];
// Upstreams may echo the origin into CORS headers or answer per API key, so these split cached answers
const READ_CACHE_KEY_HEADERS = ['origin', 'authorization', 'x-api-key'];
const TLS_HANDSHAKE_RECORD = 0x16;

let tlsOptionsCache;

if (import.meta.url === pathToFileURL(process.argv[1]).href && process.argv.includes('--env')) {
  // For a build on another machine than the guard, such as CI, where every shard runs its own guard
  console.log(getEnvLines(DEFAULT_UPSTREAMS).join('\n'));
} else if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const guard = await startBroadcastGuard({
    upstreams: DEFAULT_UPSTREAMS.map((upstream) => ({ ...upstream, port: upstream.port + PORT_OFFSET })),
    controlPort: CONTROL_PORT + PORT_OFFSET,
    logPath: process.env.BROADCAST_GUARD_LOG,
    transportLogPath: process.env.BROADCAST_GUARD_TRANSPORT_LOG,
    tonEmulatorUrl: DEFAULT_UPSTREAMS[0].target,
    fixturesDir: process.env.BROADCAST_GUARD_FIXTURES_DIR ?? path.join(import.meta.dirname, '../maestro/fixtures'),
    baseFixtures: process.env.BROADCAST_GUARD_BASE_FIXTURES?.split(',').filter(Boolean),
    recordDir: process.env.BROADCAST_GUARD_RECORD_DIR,
    recordPaths: process.env.BROADCAST_GUARD_RECORD_PATHS,
    readCacheMs: Number(process.env.BROADCAST_GUARD_READ_CACHE_MS || DEFAULT_READ_CACHE_MS),
    passTon: getPassTonPolicy(process.env),
    passSolana: getPassSolanaPolicy(process.env),
    passEvm: getPassEvmPolicy(process.env),
    shouldKeepSwapLimits: process.env.BROADCAST_GUARD_KEEP_SWAP_LIMITS === '1',
    shouldRefuseBackendWrites: process.env.BROADCAST_GUARD_REFUSE_BACKEND_WRITES === '1',
    clientConfigUrl: process.env.BROADCAST_GUARD_CLIENT_CONFIG_URL || undefined,
  });
  console.log('Build the app with:\n');
  console.log(guard.envLines.join('\n'));
  console.log(`\nIntercepted broadcasts: http://${HOST}:${guard.controlPort}/ (JSON: /broadcasts)`);
  if (guard.passTon) {
    console.log(`Passes to mainnet at most ${guard.passTon.maxCount} TON broadcasts of one wallet`);
  }
  if (guard.passEvm) {
    console.log(`Passes to mainnet at most ${guard.passEvm.maxCount} EVM broadcasts of one wallet`);
  }
  if (guard.passSolana) {
    console.log(`Passes to mainnet at most ${guard.passSolana.maxCount} Solana broadcasts of one wallet`);
  }
}

/**
 * Proxies mainnet API hosts with every read passed through and every broadcast answered locally, so an E2E case
 * signs a real transaction that never reaches the chain. One port per host keeps the app's per-origin throttling.
 * Each port also takes TLS with a self-signed certificate, made with `openssl`. A socket to a chain or the backend that
 * the guard does not relay stays open with its frames dropped.
 * With `tonEmulatorUrl`, every intercepted TON message is also emulated there with its signature checked, which shows
 * whether the chain would have accepted it.
 * Fixtures set through the control port answer matching reads in place of the upstream, and refused backend requests in
 * place of the refusal, late or never if they say so, so a case can show the app any state or answer to a submit; no
 * fixture answers a send to a chain host. A fixture with `requestBody` answers only a request whose body its regexes
 * all match, and matching keeps no part of the body. A fixture with `rpcMethod` answers with its `result` each
 * JSON-RPC call of that method whose params its `rpcParams` regex matches, under the call's own id and also within a
 * batch, whose other calls go on to the upstream. `GET /fixtures` gives each fixture's `matched`, the number of
 * requests or calls it answered. `POST /fixtures?load=<name>` adds the ones in `<fixturesDir>/<name>.yaml` or
 * `<name>.json`. The fixtures named in `baseFixtures` load at start and stay through `PUT` and `DELETE`, below every
 * fixture added later, and `GET /fixtures` leaves them out. A `reserveKeyRecords` fixture answers toncenter's lookup of
 * reserve key records with the self-transfers of such records that the guard recorded since it was set, other than
 * refused, gasless and dropped ones, until `PUT` or `DELETE /fixtures`. Transport fixtures sent with `?scope=<id>` act
 * only on the sockets whose handshake carries the cookie `broadcast_guard_scope=<id>`, and each `/fixtures` method acts
 * only on the fixtures of its `scope`, or without one on the unscoped ones, so parallel web cases keep theirs apart.
 * A Futures build whose L1 `Agent` payload has a zero `connectionId` gets that of its action and nonce, which the app
 * checks.
 * With `recordDir`, real answers to `recordPaths` are saved there to start fixtures from.
 * With `readCacheMs`, identical chain reads in flight or answered successfully within that time reach the upstream
 * once, with the exceptions listed in `tests/maestro/WRITING_FLOWS.md`; a cache hit saves no recording.
 * With `passTon`, a TON broadcast from `passTon.from` within its limits reaches mainnet, and so do a Solana
 * one from `passSolana.from` with `passSolana` and an EVM one from `passEvm.from` with `passEvm`, see
 * "Real mainnet operations" in `tests/maestro/WRITING_FLOWS.md`.
 * The backend config the app reads says swaps are open in its region, unless `shouldKeepSwapLimits` is set.
 * With `clientConfigUrl`, that config comes from the backend at that URL, while every other backend call still goes
 * to the backend upstream, so the app runs with the features another backend turns on for its clients.
 * A router set through `POST /swap-router` is added to every swap estimate the app asks for, so its swaps are priced
 * and built on that router alone, until `POST /swap-router` sets it back to `null`. `GET /swap-router` also names the
 * router of the app's latest swap build since then, as `lastBuild`.
 * With `transportLogPath`, each relayed transport socket appends its opening with its scope, texts other than
 * heartbeats, errors and the side that closed it there as JSON lines, up to `MAX_TRANSPORT_LOG_BYTES`; a backend text
 * the fixtures changed also lists the texts the app got instead, as `toApp`.
 * With `shouldRefuseBackendWrites`, the backend POSTs it keeps as users' data are refused and logged, not recorded.
 * A failure added through `PUT /failure` makes the TON broadcasts whose messages carry its comment fail as a host that
 * is offline, broken or slow would, as the chain refuses a message signed by a wrong device clock or one whose seqno is
 * taken, or as the host refuses a request with a message of its own, still recorded, until `DELETE /failure?comment=<comment>` or its `ttlMs`.
 */
export async function startBroadcastGuard({
  upstreams, controlPort, logPath, transportLogPath, tonEmulatorUrl, fixturesDir, baseFixtures = [], recordDir,
  recordPaths, readCacheMs, passTon, passSolana, passEvm, shouldKeepSwapLimits, shouldRefuseBackendWrites,
  clientConfigUrl,
}) {
  const broadcasts = [];
  const proxiedCounts = {};
  const fixtures = [];
  const reserveKeyRecords = [];
  const swapRouter = { label: undefined, lastBuild: undefined };
  const recordPattern = recordDir && new RegExp(recordPaths || '.');
  if (recordDir) fs.mkdirSync(recordDir, { recursive: true });
  const servers = [];
  const passedTonHashes = new Set();
  const passedSolanaTransactions = new Set();
  const passedEvmTransactions = new Set();
  const failures = [];
  const backendReads = new Map();
  // The functions that close the sockets the servers do not track: upgraded ones and those not yet read
  const heldSockets = new Set();
  const tlsOptions = getTlsOptions();
  // When the backend last answered a subscribe of the app, by scope, after which the app reads its wallets from there
  const transport = { subscribedAtByScope: new Map() };

  function log(entry) {
    if (logPath) fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
  }

  const logTransport = createTransportLog(transportLogPath);

  function record({ boc, ...broadcast }) {
    const entry = { at: new Date().toISOString(), ...broadcast };
    broadcasts.push(entry);
    log(entry);
    console.log(`Intercepted ${entry.chain} broadcast ${entry.hash}`);
    if (entry.chain === 'ton' && boc && getIsPublishedRecord(entry.details)
      && fixtures.some((fixture) => fixture.reserveKeyRecords)) {
      keepReserveKeyRecords(reserveKeyRecords, boc, entry.hash);
    }

    if (entry.chain !== 'ton' || !tonEmulatorUrl) return;
    if (entry.details.isPassed && !entry.details.isDry) {
      // The chain has taken the wallet's seqno by the time an emulation would run
      entry.emulation = { status: 'skipped', error: 'passed to mainnet' };
      return;
    }
    if (entry.details.isGasless) {
      // A W5 gasless body is signed for the relayer's internal message, which the wallet rejects as an external one
      entry.emulation = { status: 'skipped', error: 'gasless, relayed by the backend' };
      return;
    }
    entry.emulation = { status: 'pending' };
    entry.emulated = emulateTonBoc(tonEmulatorUrl, boc).then((emulation) => {
      entry.emulation = emulation;
      log({ hash: entry.hash, emulation });
      console.log(`Emulated ${entry.hash}: ${emulation.isAccepted ? 'accepted' : `rejected (${emulation.error})`}`);
    });
  }

  // `pass` sends it to mainnet, `dry` answers it as usual although it would have passed, `refuse` fails it, `intercept`
  // answers it as usual. Counted when decided, so broadcasts in flight together cannot exceed
  // `maxCount`; a resent message takes no second slot.
  function decideTonBroadcast(boc, details) {
    if (!passTon?.from || !Address.parseRaw(details.from).equals(passTon.from)) return 'intercept';
    if (passedTonHashes.has(details.hash)) return passTon.isDry ? 'dry' : 'pass';
    if (passedTonHashes.size >= passTon.maxCount) return 'refuse';

    const sends = readTonWalletSends(loadMessage(Cell.fromBase64(boc).beginParse()).body);
    const isPassable = sends?.length && sends.every(({ mode, message }) => (
      (mode & ~PASSABLE_SEND_MODES) === 0 && message.info.type === 'internal' && !message.info.value.other?.size
    ));
    if (!isPassable) return 'refuse';

    const nanotons = sends.reduce((sum, { message }) => sum + message.info.value.coins, 0n);
    const isJettonWithinLimit = sends.every(({ message }) => {
      const jettonUnits = readJettonUnits(message.body);
      if (!jettonUnits) return true;
      if (jettonUnits.amount === undefined) return false;
      if (jettonUnits.op === JETTON_TRANSFER_OP && STON_V1_PTON_WALLETS.has(message.info.dest.toRawString())) {
        return jettonUnits.amount <= message.info.value.coins;
      }
      return jettonUnits.amount <= (jettonUnits.op === JETTON_BURN_OP ? passTon.maxBurnUnits : passTon.maxJettonUnits);
    });
    if (nanotons > passTon.maxNanoton || !isJettonWithinLimit) return 'refuse';

    passedTonHashes.add(details.hash);
    return passTon.isDry ? 'dry' : 'pass';
  }

  // Decides as `decideTonBroadcast` does, for a transaction that spends only what `readSolanaSpend` reads.
  // A resent transaction carries the same bytes, and `readSolanaSpend` refuses bytes past the transaction, so a resend
  // takes no second slot.
  function decideSolanaBroadcast(bytes) {
    if (!passSolana?.from) return 'intercept';
    const key = Buffer.from(bytes).toString('base64');
    if (passedSolanaTransactions.has(key)) return passSolana.isDry ? 'dry' : 'pass';

    const spend = readSolanaSpend(bytes, passSolana.from, passSolana.mints);
    if (!spend) return readSolanaFeePayer(bytes) === passSolana.from ? 'refuse' : 'intercept';
    if (passedSolanaTransactions.size >= passSolana.maxCount) return 'refuse';
    if (spend.lamports > passSolana.maxLamports || spend.tokenUnits > passSolana.maxTokenUnits
      || spend.feeLamports > passSolana.maxFeeLamports) {
      return 'refuse';
    }

    passedSolanaTransactions.add(key);
    return passSolana.isDry ? 'dry' : 'pass';
  }

  // Decides as `decideTonBroadcast` does, for a transaction that spends only what `readEvmSpend` reads
  function decideEvmBroadcast(raw, from) {
    if (!passEvm?.from || from?.toLowerCase() !== passEvm.from.toLowerCase()) return 'intercept';
    const key = raw.toLowerCase();
    if (passedEvmTransactions.has(key)) return passEvm.isDry ? 'dry' : 'pass';

    const spend = readEvmSpend(raw, passEvm.from);
    if (!spend || !passEvm.chainIds.has(spend.chainId)) return 'refuse';
    const target = buildEvmChainKey(spend.chainId, spend.to);
    // A receiver with code runs it with the wallet as sender, so a value transfer goes only to listed addresses
    const isListedTarget = spend.isTokenTransfer
      ? passEvm.tokens.has(target)
      : spend.to.toLowerCase() === passEvm.from.toLowerCase() || passEvm.recipients.has(target);
    if (!isListedTarget) return 'refuse';
    if (passedEvmTransactions.size >= passEvm.maxCount) return 'refuse';
    if (spend.wei > passEvm.maxWei || spend.tokenUnits > passEvm.maxTokenUnits || spend.feeWei > passEvm.maxFeeWei) {
      return 'refuse';
    }

    passedEvmTransactions.add(key);
    return passEvm.isDry ? 'dry' : 'pass';
  }

  function saveResponse(upstream, req, url, status, body) {
    keepBackendRead(backendReads, upstream, req, url, status, body);
    const target = url.pathname + url.search;
    if (!recordPattern?.test(target)) return;

    let parsed;
    try {
      parsed = JSON.parse(body.toString());
    } catch {
      return;
    }
    const name = `${Date.now()}-${upstream.chain}-${target.replace(/[^\w.-]+/g, '_').slice(0, 120)}.json`;
    const fixture = { chain: upstream.chain, method: req.method, path: target, status, body: parsed };
    fs.writeFileSync(path.join(recordDir, name), `${JSON.stringify(fixture, undefined, 2)}\n`);
  }

  const envLines = [];
  for (const upstream of upstreams) {
    const readCache = readCacheMs > 0 ? createReadCache(readCacheMs) : undefined;
    const server = await listen(upstream.port, (req, res) => {
      proxiedCounts[upstream.chain] = (proxiedCounts[upstream.chain] ?? 0) + 1;
      void handleProxyRequest(upstream, req, res, withFailures(res, failures, {
        record, fixtures, saveResponse, readCache, decideTonBroadcast, decideSolanaBroadcast, decideEvmBroadcast,
        shouldKeepSwapLimits, swapRouter, shouldRefuseBackendWrites, clientConfigUrl,
        answerReserveKeyLookup: (query) => buildReserveKeyLookup(reserveKeyRecords, query),
      }));
    });
    if (tlsOptions) acceptTls(server, tlsOptions, heldSockets);
    // The transport socket of the app and Hyperliquid's `/ws` only read, so they are relayed. Any other socket of a
    // chain or the backend is held open with every frame dropped, as Chromium delays a page's new sockets while others
    // keep failing; the server refuses the rest
    server.on('upgrade', (req, socket, head) => {
      if (upstream.chain === 'hyperliquid' && getIsHyperliquidUpgrade(req)) {
        proxiedCounts[upstream.chain] = (proxiedCounts[upstream.chain] ?? 0) + 1;
        const closeSocket = relayTransportSocket(req, socket, head, {
          target: upstream.target,
          shouldDropAppBinary: true,
          rewriteAppText: (text) => {
            const read = buildHyperliquidSocketRead(text);
            if (read) {
              if (hasAccountFixture(fixtures, read.subscription)) return [];
              return [JSON.stringify(read)];
            }
            // The app's info reads are dropped like any other text, but only the rest, such as a signed action, is
            // recorded as refused
            if (!getIsHyperliquidSocketInfoPost(text)) {
              record({ chain: 'hyperliquid', hash: undefined, details: { isBlocked: true, method: 'WS', path: '/ws' } });
            }
            return [];
          },
          onError: (err) => console.error(`hyperliquid socket: ${err.message}`),
        });
        holdSocket(heldSockets, socket, closeSocket);
        return;
      }
      if (upstream.chain !== 'backend' || !getIsTransportUpgrade(req)) {
        if (!HELD_SOCKET_CHAINS.has(upstream.chain)) {
          socket.destroy();
          return;
        }
        const heldSocket = acceptWebSocket(req, socket, head, { onText: () => undefined });
        if (heldSocket) holdSocket(heldSockets, socket, heldSocket.close);
        return;
      }
      proxiedCounts[upstream.chain] = (proxiedCounts[upstream.chain] ?? 0) + 1;
      req.url = markTestBuildSocketUrl(req.url);
      const scope = readSocketScope(req.headers.cookie);
      const getSocketFixtures = () => fixtures.filter((fixture) => fixture.scope === undefined || fixture.scope === scope);
      const logSocket = logTransport.openSocket({ url: req.url, scope });
      const rewriter = createTransportFixtureRewriter(getSocketFixtures, () => {
        transport.subscribedAtByScope.set(scope, performance.now());
      });
      const closeSocket = relayTransportSocket(req, socket, head, {
        target: upstream.target,
        rewriteAppText: (text) => {
          logSocket({ from: 'app', text });
          return rewriter.rewriteAppText(text);
        },
        rewriteBackendText: (text) => {
          const toApp = rewriter.rewriteBackendText(text);
          const isRewritten = toApp.length !== 1 || toApp[0] !== text;
          logSocket({ from: 'backend', text, ...(isRewritten && { toApp }) });
          return toApp;
        },
        onError: (err) => {
          console.error(`backend transport socket: ${err.message}`);
          logSocket({ event: 'error', message: err.message });
        },
        onClose: (side) => logSocket({ event: 'close', by: side }),
      });
      holdSocket(heldSockets, socket, closeSocket);
    });
    servers.push(server);
    envLines.push(...getEnvLines([{ ...upstream, port: server.address().port }]));
  }

  const fixtureChains = new Set(upstreams.map((upstream) => upstream.chain));
  // The transport is a socket of the backend, so its fixtures act where the backend is proxied
  if (fixtureChains.has('backend')) fixtureChains.add('transport');
  for (const name of baseFixtures) {
    const loaded = readNamedFixtures(fixturesDir, name);
    if (loaded.error || !loaded.added.every((fixture) => isValidFixture(fixture, fixtureChains))) {
      await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
      throw new Error(`Base fixture ${name}: ${loaded.error ?? 'an invalid fixture'}`);
    }
    fixtures.push(...loaded.added.map((fixture) => ({ ...fixture, matched: 0, isBase: true, addedAt: performance.now() })));
  }
  const control = await listen(controlPort, (req, res) => {
    handleControlRequest(req, res, broadcasts, proxiedCounts, {
      fixtures, reserveKeyRecords, fixturesDir, fixtureChains, passTon, passSolana, passEvm, failures, swapRouter,
      backendReads, transport,
    }).catch((err) => {
      if (!res.headersSent) sendJson(res, { error: String(err) }, 400);
    });
  });
  servers.push(control);

  return {
    broadcasts,
    envLines,
    passTon,
    passSolana,
    passEvm,
    controlPort: control.address().port,
    ports: servers.slice(0, -1).map((server) => server.address().port),
    // A held `slow` answer would keep its connection, and so `close`, open until its delay ends
    close: () => {
      for (const closeSocket of heldSockets) closeSocket();
      return Promise.all(servers.map((server) => new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      })));
    },
  };
}

function createTransportLog(logPath) {
  let socketCount = 0;
  let loggedBytes = 0;
  let isTruncated = false;

  function append(entry) {
    if (!logPath || isTruncated) return;
    const line = `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`;
    loggedBytes += Buffer.byteLength(line);
    if (loggedBytes > MAX_TRANSPORT_LOG_BYTES) {
      isTruncated = true;
      fs.appendFileSync(logPath, `${JSON.stringify({ truncated: true })}\n`);
      return;
    }
    fs.appendFileSync(logPath, line);
  }

  return {
    openSocket: ({ url, scope }) => {
      const socket = ++socketCount;
      append({ socket, event: 'open', url, scope });
      return (entry) => {
        if (!TRANSPORT_HEARTBEATS.has(entry.text)) append({ socket, ...entry });
      };
    },
  };
}

function getIsHyperliquidUpgrade(req) {
  return HYPERLIQUID_SOCKET_PATH.test(req.url) && req.headers.upgrade?.toLowerCase() === 'websocket';
}

// Only what was checked goes on, so Hyperliquid never parses a key the guard did not read
function buildHyperliquidSocketRead(text) {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isPlainObject(message) || !HYPERLIQUID_SOCKET_METHODS.has(message.method)) return undefined;
  if (message.method === 'ping') return { method: 'ping' };
  if (!isPlainObject(message.subscription)) return undefined;
  return { method: message.method, subscription: message.subscription };
}

function getIsHyperliquidSocketInfoPost(text) {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return false;
  }
  return isPlainObject(message) && message.method === 'post' && isPlainObject(message.request)
    && message.request.type === 'info';
}

// Maestro routes the account over HTTP. Its live books would replace the fixture, but prices must keep streaming.
function hasAccountFixture(fixtures, subscription) {
  if (subscription?.type !== 'spotState' && subscription?.type !== 'allDexsClearinghouseState') return false;
  const body = JSON.stringify({ type: 'clearinghouseState', user: subscription.user });
  return Boolean(findFixture(fixtures, 'backend', 'POST', new URL('http://localhost/hyperliquid/info'), body));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// The transport handshake names the environment in its query, where the HTTP calls carry a header
function markTestBuildSocketUrl(path) {
  const url = new URL(path, 'http://localhost');
  url.searchParams.set('env', TEST_APP_ENV);
  return `${url.pathname}${url.search}`;
}

async function handleProxyRequest(upstream, req, res, {
  record, fixtures, saveResponse, readCache, decideTonBroadcast, decideSolanaBroadcast, decideEvmBroadcast,
  getIsBroadcastDropped, shouldKeepSwapLimits, swapRouter, shouldRefuseBackendWrites, clientConfigUrl,
  answerReserveKeyLookup,
}) {
  try {
    // A browser app is served from another local port, and an upstream allows CORS only for its own origins
    if (req.method === 'OPTIONS' && getIsLocalOrigin(req.headers.origin)) {
      sendPreflight(req, res);
      return;
    }

    if (upstream.chain === 'backend') req.headers['x-app-env'] = TEST_APP_ENV;

    const body = await readBody(req);
    // Joined to the origin rather than resolved, so a `//other-host/` target cannot pick the upstream
    const url = new URL(`${new URL(upstream.target).origin}${req.url.startsWith('/') ? '' : '/'}${req.url}`);
    const sendPath = canonicalizePath(url.pathname);
    if (sendPath === undefined || hasHiddenRpc(upstream.chain, req, body)) {
      record({ chain: upstream.chain, hash: undefined, details: { isBlocked: true, method: req.method, path: url.pathname } });
      sendJson(res, { error: BLOCKED_ERROR }, 503);
      return;
    }

    // The Android app's SDK page has the origin `null`, and the guard answers the send that follows itself
    if (req.method === 'OPTIONS' && req.headers.origin === 'null' && upstream.chain === 'tron'
      && TRON_SEND_PATH.test(sendPath)) {
      sendPreflight(req, res);
      return;
    }

    if (req.method === 'POST' && upstream.chain === 'tron' && TRON_SEND_PATH.test(sendPath)) {
      const transaction = JSON.parse(body.toString());
      record({ chain: 'tron', hash: transaction.txID, details: describeTronTransaction(transaction) });
      sendJson(res, { result: true, txid: transaction.txID });
      return;
    }

    if (req.method === 'POST' && upstream.chain === 'tron' && TRON_HEX_SEND_PATH.test(sendPath)) {
      record({ chain: 'tron', hash: undefined, details: { isBlocked: true, path: url.pathname } });
      sendJson(res, { error: BLOCKED_ERROR }, 503);
      return;
    }

    if (req.method === 'POST' && upstream.chain === 'utxo' && UTXO_SEND_PATH.test(sendPath)) {
      const { id, outputs } = describeUtxoTransaction(body.toString().trim());
      record({ chain: 'utxo', hash: id, details: { outputs } });
      sendJson(res, { result: id });
      return;
    }

    if (req.method === 'POST' && upstream.chain === 'ton' && TON_SEND_PATH.test(sendPath)) {
      const { boc } = JSON.parse(body.toString());
      const details = describeTonBoc(boc);
      const decision = decideTonBroadcast(boc, details);
      if (decision === 'pass') {
        record({ chain: 'ton', hash: details.hash, details: { ...details, isPassed: true }, boc });
        // Only the inspected message goes on: a tonapi body may carry a `batch` of others, the query anything
        await forward(new URL(url.pathname, url.origin), req, res, Buffer.from(JSON.stringify({ boc })), { canRetry: false });
        return;
      }
      if (decision === 'refuse') {
        record({ chain: 'ton', hash: details.hash, details: { ...details, isBlocked: true }, boc });
        sendJson(res, { error: BLOCKED_ERROR }, 503);
        return;
      }
      const dryDetails = decision === 'dry' ? { isPassed: true, isDry: true } : {};
      record({ chain: 'ton', hash: details.hash, details: { ...details, ...dryDetails }, boc });
      sendJson(res, { message_hash: details.hash });
      return;
    }

    // The Android app's SDK page has the origin `null`, and the guard answers the send that follows itself
    if (req.method === 'OPTIONS' && req.headers.origin === 'null' && upstream.chain === 'backend'
      && DIESEL_SEND_PATH.test(sendPath)) {
      sendPreflight(req, res);
      return;
    }

    if (req.method === 'POST' && upstream.chain === 'backend' && DIESEL_SEND_PATH.test(sendPath)) {
      const { boc } = JSON.parse(body.toString());
      const details = { ...describeTonBoc(boc), isGasless: true };
      record({ chain: 'ton', hash: details.hash, details, boc });
      sendJson(res, { result: 'ok' });
      return;
    }

    if (shouldRefuseBackendWrites && upstream.chain === 'backend' && !BODYLESS_METHODS.has(req.method)
      && req.method !== 'OPTIONS' && BACKEND_KEPT_POSTS.test(sendPath)) {
      // Not a broadcast, so a case that checks the guard caught nothing before signing does not see it
      console.log(`backend ${req.method} ${url.pathname.slice(0, 80)}: refused, as the backend keeps it`);
      sendJson(res, { error: BLOCKED_ERROR }, 503);
      return;
    }

    const blocked = upstream.chain === 'backend' && req.method === 'POST'
      && BLOCKED_BACKEND_PATHS.find(({ path }) => path.test(sendPath));
    const isUnknownBackendPost = upstream.chain === 'backend' && !BODYLESS_METHODS.has(req.method)
      && req.method !== 'OPTIONS'
      && (!BACKEND_POST_READS.test(sendPath) || (SWAP_BUILD_PATH.test(sendPath) && !isDexSwapBuild(body)));
    const isOtherSendForm = (upstream.chain === 'utxo' && UTXO_GET_SEND_PATH.test(sendPath))
      || (req.method !== 'POST' && SEND_PATHS[upstream.chain]?.test(sendPath))
      // Backend POSTs are covered by the read allow-list above, its other methods are not
      || (SEND_LIKE_PATH.test(sendPath) && (upstream.chain !== 'backend' || req.method !== 'POST'));
    if (blocked || isUnknownBackendPost || isOtherSendForm) {
      // A backend fixture answers what the guard keeps from the chain, so a case shows the app any answer to a submit;
      // a send to a chain host never gets one
      const fixture = upstream.chain === 'backend' && findFixture(fixtures, upstream.chain, req.method, url, body);
      const details = blocked
        ? { isGasless: true, isBlocked: true, path: url.pathname }
        : { isBlocked: true, method: req.method, path: url.pathname };
      if (fixture || !UNPROMPTED_POSTS.test(sendPath)) {
        record({
          chain: blocked ? blocked.chain : upstream.chain,
          hash: undefined,
          details: fixture ? { ...details, isAnsweredByFixture: true } : details,
        });
      } else {
        console.log(`${upstream.chain} ${req.method} ${sendPath}: refused, as the app repeats it by itself`);
      }
      if (fixture) {
        sendFixture(res, fixture);
      } else {
        sendJson(res, { error: BLOCKED_ERROR }, 503);
      }
      return;
    }

    const rpc = BODYLESS_METHODS.has(req.method) ? undefined : parseJsonRpc(body);
    // A fixture for a read on a JSON-RPC path must not answer a send in the same body
    const hasRpcSend = rpc && [].concat(rpc).some((call) => isJsonRpcSend(upstream.chain, call));
    const fixture = hasRpcSend ? undefined : findFixture(fixtures, upstream.chain, req.method, url, body);
    const rpcFixtures = rpc ? findRpcFixtures(fixtures, upstream.chain, url, rpc) : new Map();
    const hasLaterRpcFixture = [...rpcFixtures.values()].some((rpcFixture) => (
      fixtures.indexOf(rpcFixture) > fixtures.indexOf(fixture)
    ));
    if (fixture && !hasLaterRpcFixture) {
      sendFixture(res, fixture, fixture.reserveKeyRecords ? answerReserveKeyLookup(url.searchParams) : fixture.body);
      return;
    }

    // A backend write may record something, such as attribution or a report, so a rate-limited one is not resent
    const canRetry = upstream.chain !== 'backend' || BODYLESS_METHODS.has(req.method);
    const onResponse = (status, responseBody) => {
      // A read the upstream refused leaves the app loading, so the log shows which host and path it was
      if (status >= 400) console.error(`${upstream.chain} ${req.method} ${url.pathname.slice(0, 80)}: HTTP ${status}`);
      saveResponse(upstream, req, url, status, responseBody);
    };
    const isConfigRead = upstream.chain === 'backend' && req.method === 'GET' && BACKEND_CONFIG_PATH.test(sendPath);
    if (isConfigRead) {
      // Joined to the origin, as the upstream's own URL is, so the request's path cannot pick the host
      const configUrl = clientConfigUrl ? new URL(`${new URL(clientConfigUrl).origin}${url.pathname}${url.search}`) : url;
      await forwardPatchedJson(configUrl, req, res, (config) => {
        // Each fresh test context would download the speech models again, even without opening the microphone.
        if (config.isTinyAsrEnabled) config.isTinyAsrEnabled = false;
        return shouldKeepSwapLimits ? config : openFeatures(config);
      }, onResponse);
      return;
    }
    // Backend answers also vary by `X-App-*` headers, so only chain hosts share reads
    const isCacheableRead = RPC_CHAINS.has(upstream.chain) && (req.method === 'GET' || (rpc && !hasRpcSend))
      && !UNCACHED_READ.test(sendPath) && ![].concat(rpc ?? []).some((call) => UNCACHED_READ.test(call?.method));
    const cache = isCacheableRead ? readCache : undefined;
    if (rpc) {
      await handleJsonRpc(upstream, url, req, res, body, rpc, {
        record, rpcFixtures, decideTonBroadcast, decideSolanaBroadcast, decideEvmBroadcast, getIsBroadcastDropped,
      }, {
        onResponse, canRetry, readCache: cache,
      });
      return;
    }

    const isBackendPost = upstream.chain === 'backend' && req.method === 'POST';
    if (swapRouter && isBackendPost && SWAP_BUILD_PATH.test(sendPath)) {
      swapRouter.lastBuild = readSwapBuildRouter(body);
    }
    const isPinnedEstimate = swapRouter?.label && isBackendPost && SWAP_ESTIMATE_PATH.test(sendPath);
    const forwardedBody = isPinnedEstimate ? pinSwapEstimate(body, swapRouter.label) : body;
    await forward(url, req, res, forwardedBody, { onResponse, canRetry, readCache: cache });
  } catch (err) {
    // Decoders quote their input, which may be a signed transaction, so only the error's kind is logged and returned
    const kind = [err?.name, err?.code].filter(Boolean).join(' ') || 'Error';
    console.error(`${upstream.chain} ${req.method} ${req.url.split('?')[0].slice(0, 80)}: ${kind}`);
    if (!res.headersSent) sendJson(res, { error: kind }, 502);
  }
}

async function handleJsonRpc(
  upstream, url, req, res, body, rpc, {
    record, rpcFixtures, decideTonBroadcast, decideSolanaBroadcast, decideEvmBroadcast, getIsBroadcastDropped,
  }, forwardOptions,
) {
  const calls = Array.isArray(rpc) ? rpc : [rpc];
  const broadcasts = calls.map((call) => interceptJsonRpcCall(upstream.chain, call));
  // A host that is down takes none of the batch, so a send beside a failed one is never passed and takes no pass slot
  const present = broadcasts.filter(Boolean);
  const dropped = present.filter((broadcast) => getIsBroadcastDropped(broadcast.details));
  if (dropped.length) {
    // The first recorded failure sets the answer, so a dropped one goes ahead of a `slow` one
    for (const broadcast of [...dropped, ...present.filter((broadcast) => !dropped.includes(broadcast))]) {
      const details = dropped.includes(broadcast) ? broadcast.details : { ...broadcast.details, isBatchDropped: true };
      record({ chain: upstream.chain, hash: broadcast.hash, details, boc: broadcast.boc });
    }
    return;
  }

  const answers = new Map();
  // A passed send goes on with only the method and message it was checked for
  const passedCalls = new Map();
  const passedHashes = [];

  for (const [index, call] of calls.entries()) {
    const broadcast = broadcasts[index];
    if (!broadcast) {
      const fixture = rpcFixtures.get(call);
      if (fixture) answers.set(call, { jsonrpc: '2.0', id: call.id, result: fixture.result });
      continue;
    }

    const decision = decideJsonRpcBroadcast(upstream.chain, broadcast, {
      decideTonBroadcast, decideSolanaBroadcast, decideEvmBroadcast,
    });
    if (decision === 'pass') {
      passedCalls.set(call, buildPassedCall(upstream.chain, call, broadcast));
      passedHashes.push(broadcast.hash);
      record({
        chain: upstream.chain,
        hash: broadcast.hash,
        details: { ...broadcast.details, isPassed: true },
        boc: broadcast.boc,
      });
      continue;
    }
    if (decision === 'refuse') {
      record({
        chain: upstream.chain,
        hash: broadcast.hash,
        details: { ...broadcast.details, isBlocked: true },
        boc: broadcast.boc,
      });
      answers.set(call, { jsonrpc: '2.0', id: call.id, error: { code: -32000, message: BLOCKED_ERROR } });
      continue;
    }

    const dryDetails = decision === 'dry' ? { isPassed: true, isDry: true } : {};
    record({ chain: upstream.chain, hash: broadcast.hash, details: { ...broadcast.details, ...dryDetails }, boc: broadcast.boc });
    answers.set(call, broadcast.error
      ? { jsonrpc: '2.0', id: call.id, error: broadcast.error }
      : { jsonrpc: '2.0', id: call.id, result: broadcast.result });
  }

  if (!answers.size && !passedCalls.size) {
    await forward(url, req, res, body, forwardOptions);
    return;
  }

  const rest = calls.filter((call) => !answers.has(call)).map((call) => passedCalls.get(call) ?? call);
  let forwarded = [];
  if (rest.length) {
    const restBody = JSON.stringify(Array.isArray(rpc) ? rest : rest[0]);
    // A send that reached the chain is never repeated, and a batch with a send is never cached
    const { response, isFetched } = await fetchShared(url, { method: 'POST', headers: req.headers }, restBody, {
      canRetry: forwardOptions.canRetry && !passedCalls.size,
      readCache: present.length ? undefined : forwardOptions.readCache,
    });
    if (!present.length) {
      if (isFetched) forwardOptions.onResponse(response.status, response.body);
    } else if (response.status >= 400) {
      const passed = passedHashes.length ? `, passed ${passedHashes.join(', ')}` : '';
      console.error(`${upstream.chain} ${req.method} ${url.pathname.slice(0, 80)}: HTTP ${response.status}${passed}`);
    }
    // Following a redirect would hand the rest of the batch to a host the guard does not see
    if (response.status >= 300 && response.status < 400) {
      sendJson(res, { error: 'Blocked a redirect of a JSON-RPC batch' }, 502);
      return;
    }
    // Merged into an HTTP 200 answer, toncenter's rate limit would read to the app as a sent message
    if (response.status >= 400) {
      res.writeHead(response.status, buildReplyHeaders(response.headers, req));
      res.end(response.body);
      return;
    }
    forwarded = [].concat(JSON.parse(response.body.toString()));
  }

  // Batch replies may come back in any order, so they are matched by id when every reply carries one
  const forwardedById = new Map(forwarded.map((reply) => [reply?.id, reply]));
  const isById = rest.every((call) => call.id !== undefined && forwardedById.has(call.id));
  const merged = calls.map((call) => answers.get(call) ?? (isById ? forwardedById.get(call.id) : forwarded.shift()));
  for (const fixture of rpcFixtures.values()) fixture.matched++;
  sendJson(res, Array.isArray(rpc) ? merged : merged[0]);
}

function canonicalizePath(pathname) {
  // Servers decode, collapse slashes, drop `;params` and ignore a trailing slash, so sends are matched on that form
  try {
    const decoded = decodeURIComponent(pathname).replace(/;[^/]*/g, '');
    return path.posix.normalize(decoded.replace(/\\/g, '/')).replace(/\/+$/, '');
  } catch {
    return undefined;
  }
}

function hasHiddenRpc(chain, req, body) {
  // A body the guard cannot read for sends is refused on chain hosts rather than forwarded
  if (!RPC_CHAINS.has(chain) || BODYLESS_METHODS.has(req.method) || !body.length) return false;
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') return true;
  const text = body.toString().replace(/^\uFEFF/, '');
  if (!/^\s*[[{]/.test(text)) return false;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return true;
  }
  // A duplicate key may be read first-wins upstream, and nested batches are not inspected
  return [].concat(parsed).some((call) => Array.isArray(call) || (call && 'method' in call && typeof call.method !== 'string'))
    || hasDuplicateKey(text);
}

function hasDuplicateKey(json) {
  const objects = [];
  let isKeyNext = false;
  for (let i = 0; i < json.length; i++) {
    const char = json[i];
    if (char === '"') {
      let end = i + 1;
      while (json[end] !== '"') end += json[end] === '\\' ? 2 : 1;
      if (isKeyNext) {
        const key = JSON.parse(json.slice(i, end + 1));
        if (objects.at(-1).has(key)) return true;
        objects.at(-1).add(key);
        isKeyNext = false;
      }
      i = end;
    } else if (char === '{') {
      objects.push(new Set());
      isKeyNext = true;
    } else if (char === '[') {
      objects.push(undefined);
    } else if (char === '}' || char === ']') {
      objects.pop();
    } else if (char === ',') {
      isKeyNext = objects.at(-1) !== undefined;
    }
  }
  return false;
}

function isJsonRpcSend(chain, call) {
  const method = call?.method;
  return typeof method === 'string' && (
    BLOCKED_RPC_METHODS[chain]?.has(method) || RPC_SEND_METHODS[chain]?.has(method) || RPC_SEND_LIKE_METHOD.test(method)
  );
}

function decideJsonRpcBroadcast(chain, broadcast, { decideTonBroadcast, decideSolanaBroadcast, decideEvmBroadcast }) {
  if (chain === 'ton' && broadcast.boc) return decideTonBroadcast(broadcast.boc, broadcast.details);
  if (chain === 'solana' && broadcast.solanaBytes) return decideSolanaBroadcast(broadcast.solanaBytes);
  if (chain === 'evm' && broadcast.evmRaw) return decideEvmBroadcast(broadcast.evmRaw, broadcast.details.from);
  return 'intercept';
}

// Builds the call that reaches the chain from the checked message alone
function buildPassedCall(chain, call, broadcast) {
  if (chain === 'evm') {
    return { jsonrpc: '2.0', id: call.id, method: call.method, params: [broadcast.evmRaw] };
  }
  if (chain === 'solana') {
    return {
      jsonrpc: '2.0',
      id: call.id,
      method: call.method,
      params: [Buffer.from(broadcast.solanaBytes).toString('base64'), readSolanaSendOptions(call.params[1])],
    };
  }
  return { jsonrpc: '2.0', id: call.id, method: call.method, params: { boc: broadcast.boc } };
}

// Preflight runs at `finalized` unless told otherwise, where a blockhash fetched at `confirmed` is not found yet
function readSolanaSendOptions(options) {
  const sendOptions = { encoding: 'base64' };
  if (SOLANA_COMMITMENTS.has(options?.preflightCommitment)) {
    sendOptions.preflightCommitment = options.preflightCommitment;
  }
  if (typeof options?.skipPreflight === 'boolean') sendOptions.skipPreflight = options.skipPreflight;
  if (isNonNegativeInteger(options?.maxRetries)) sendOptions.maxRetries = options.maxRetries;
  if (isNonNegativeInteger(options?.minContextSlot)) sendOptions.minContextSlot = options.minContextSlot;
  return sendOptions;
}

function isNonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function interceptJsonRpcCall(chain, call) {
  if (BLOCKED_RPC_METHODS[chain]?.has(call.method)) {
    return {
      details: { isGasless: true, isBlocked: true, method: call.method },
      error: { code: -32000, message: BLOCKED_ERROR },
    };
  }

  if (chain === 'ton' && TON_SEND_METHODS.has(call.method)) {
    const details = describeTonBoc(call.params.boc);
    return {
      hash: details.hash, details, boc: call.params.boc, result: { '@type': 'raw.extMessageInfo', hash: details.hash },
    };
  }

  if (chain === 'evm' && call.method === 'eth_sendRawTransaction') {
    const transaction = EvmTransaction.from(call.params[0]);
    return {
      hash: transaction.hash,
      result: transaction.hash,
      details: {
        chainId: transaction.chainId.toString(),
        from: transaction.from,
        to: transaction.to,
        amount: transaction.value.toString(),
        data: transaction.data,
      },
      evmRaw: typeof call.params[0] === 'string' ? call.params[0] : undefined,
    };
  }

  if (chain === 'solana' && call.method === 'sendTransaction') {
    const solanaBytes = readSolanaTransactionBytes(call.params[0], call.params[1]?.encoding);
    // A wire transaction starts with a one-byte signature count while it has fewer than 128 signers, and the first
    // signature names the transaction
    const signature = getBase58Decoder().decode(solanaBytes.subarray(1, SOLANA_SIGNATURE_END));
    return { hash: signature, result: signature, details: describeSolanaTransaction(solanaBytes), solanaBytes };
  }

  if (RPC_SEND_LIKE_METHOD.test(call.method)) {
    return { details: { isBlocked: true, method: call.method }, error: { code: -32000, message: BLOCKED_ERROR } };
  }

  return undefined;
}

async function emulateTonBoc(emulatorUrl, boc) {
  try {
    // The emulator never broadcasts, so a rate-limited emulation is safe to repeat
    const response = await fetchUpstream(new URL(EMULATION_PATH, emulatorUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // Unlike the app's fee estimate, the signature is checked: that is what the chain would do
      body: JSON.stringify({ boc, ignore_chksig: false, include_code_data: false, with_actions: false }),
      // A followed redirect would hand the signed message to a host that may broadcast it
      redirect: 'manual',
    }, true, EMULATION_RATE_LIMIT_RETRIES);
    if (response.status >= 300 && response.status < 400) {
      return { status: 'failed', isAccepted: false, error: `Refused a redirect (HTTP ${response.status})`, transactions: [] };
    }
    const result = await response.json();
    if (!response.ok || !result.transactions) {
      return { status: 'done', isAccepted: false, error: result.error ?? `HTTP ${response.status}`, transactions: [] };
    }

    return summarizeEmulation(result);
  } catch (err) {
    return { status: 'failed', isAccepted: false, error: String(err), transactions: [] };
  }
}

function summarizeEmulation(result) {
  const transactions = Object.values(result.transactions)
    .sort((a, b) => Number(BigInt(a.lt) - BigInt(b.lt)))
    .map(({ account, total_fees: fees, description, in_msg: inMessage }) => ({
      account,
      fees,
      value: inMessage?.value ?? undefined,
      isAborted: description.aborted,
      computeExitCode: description.compute_ph?.skipped ? undefined : description.compute_ph?.exit_code,
      actionResultCode: description.action?.result_code,
    }));
  const failed = transactions.find((transaction) => transaction.isAborted);

  return {
    status: 'done',
    isAccepted: transactions.length > 0 && !failed,
    error: failed && `${failed.account} aborted, exit code ${failed.computeExitCode ?? '-'}`,
    totalFees: transactions.reduce((sum, transaction) => sum + BigInt(transaction.fees), 0n).toString(),
    transactions,
  };
}

function renderBroadcastsPage(broadcasts, proxiedCounts) {
  const rows = broadcasts.slice().reverse().map((broadcast) => {
    const { emulation } = broadcast;
    const verdict = describeEmulation(emulation);
    const messages = (broadcast.details.messages ?? []).map((message) => (message.jetton
      ? `jetton ${message.jetton.amount} → ${message.jetton.to}`
      : `${formatTon(message.amount)} TON → ${message.to}`)).join('<br>');
    const steps = (emulation?.transactions ?? []).map((transaction) => (
      // The emulator's answer is outside data, so it is escaped like the verdict
      escapeHtml(`${transaction.isAborted ? '✗' : '✓'} ${transaction.account} exit ${transaction.computeExitCode ?? '-'}`)
    )).join('<br>');
    const color = emulation?.isAccepted ? '#1a7f37' : emulation?.status === 'pending' ? '#9a6700' : '#cf222e';

    return `<tr><td>${broadcast.at.slice(11, 19)}</td><td>${broadcast.chain}${broadcast.details.isGasless ? ' gasless' : ''}`
      + `</td><td>${messages}</td><td style="color:${color}"><b>${escapeHtml(verdict)}</b><br><small>${steps}</small></td></tr>`;
  }).join('');

  return `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="2"><title>Broadcast guard</title>
<style>body{font:14px system-ui;margin:16px}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left;vertical-align:top}
small{color:#555;font-family:monospace}</style>
<body hidden>
<h2>Intercepted broadcasts</h2><p>Nothing here reached the chain. Proxied requests: ${escapeHtml(JSON.stringify(proxiedCounts))}</p>
<table><tr><th>Time</th><th>Chain</th><th>Transfers</th><th>Emulation (signature checked)</th></tr>${rows}</table>
${TEST_PAGE_END}`;
}

function describeEmulation(emulation) {
  if (!emulation) return 'not emulated';
  if (emulation.status === 'skipped') return `not emulated: ${emulation.error}`;
  if (emulation.status === 'pending') return 'emulating…';
  if (emulation.isAccepted) return `accepted, fees ${formatTon(emulation.totalFees)} TON`;
  return `rejected: ${emulation.error}`;
}

function formatTon(nanotons) {
  return (Number(nanotons) / 1e9).toFixed(6);
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
}

function describeTonBoc(boc) {
  const root = Cell.fromBase64(boc);
  const external = loadMessage(root.beginParse());
  const wallet = readTonWallet(external.body);

  return {
    hash: root.hash().toString('base64'),
    from: external.info.dest.toRawString(),
    ...(wallet && { wallet: wallet.header }),
    // A wallet's own sends keep their order, repeats and send modes
    messages: wallet
      ? wallet.sends.filter(({ message }) => isTonInternalMessage(message))
        .map(({ message, mode }) => describeTonMessage(message, mode))
      : findTonInternalMessages(external.body),
  };
}

/**
 * The version, seqno and expiry a W5 or v4 wallet body carries, with its sends, or `undefined` for another layout.
 * A v4 body counts as one only when it reads as a plain send, the only action the app signs with v4.
 */
function readTonWallet(body) {
  try {
    const slice = body.beginParse();
    const isW5 = slice.remainingBits >= 32 && slice.preloadUint(32) === W5_SIGNED_EXTERNAL_OP;
    const sends = readTonWalletSends(body);
    if (!sends) return undefined;

    slice.skip(isW5 ? 64 : WALLET_SIGNATURE_BITS + 32); // W5: op and wallet id; v4: signature and subwallet id
    const validUntil = slice.loadUint(32);
    const seqno = slice.loadUint(32);

    return { header: { version: isW5 ? 'w5' : 'v4', seqno, validUntil }, sends };
  } catch {
    return undefined;
  }
}

/**
 * The op and amount of a jetton transfer or burn, with `amount` left out when the body does not read as one; `undefined`
 * for any other body
 */
function readJettonUnits(body) {
  const slice = body.beginParse();
  if (slice.remainingBits < 32) return undefined;
  const op = slice.loadUint(32);
  if (op !== JETTON_TRANSFER_OP && op !== JETTON_BURN_OP) return undefined;
  try {
    slice.skip(64);
    return { op, amount: slice.loadCoins() };
  } catch {
    return { op };
  }
}

/**
 * The sends a W5 or v4 wallet body asks for, in order and with repeats, or `undefined` for any other layout or action,
 * such as a W5 extension or a v4 plugin call.
 */
function readTonWalletSends(body) {
  try {
    const slice = body.beginParse();
    return slice.remainingBits >= 32 && slice.preloadUint(32) === W5_SIGNED_EXTERNAL_OP
      ? readW5Sends(slice)
      : readV4Sends(slice);
  } catch {
    return undefined;
  }
}

function readW5Sends(slice) {
  slice.skip(32 + 32 + 32 + 32); // Op, wallet id, valid until, seqno
  let actionCell = slice.loadMaybeRef();
  const hasOtherActions = slice.loadBit();
  if (hasOtherActions || slice.remainingBits !== WALLET_SIGNATURE_BITS || slice.remainingRefs) return undefined;

  const sends = [];
  while (actionCell && (actionCell.bits.length || actionCell.refs.length)) {
    const action = actionCell.beginParse();
    actionCell = action.loadRef();
    if (action.loadUint(32) !== W5_SEND_MESSAGE_ACTION) return undefined;
    const mode = action.loadUint(8);
    const cell = action.loadRef();
    sends.unshift({ mode, cell, message: loadMessageRelaxed(cell.beginParse()) });
    if (action.remainingBits || action.remainingRefs) return undefined;
  }
  return sends;
}

function readV4Sends(slice) {
  slice.skip(WALLET_SIGNATURE_BITS + 32 + 32 + 32); // Signature, subwallet id, valid until, seqno
  const isSimpleSend = slice.loadUint(8) === 0;
  if (!isSimpleSend || slice.remainingBits !== slice.remainingRefs * 8) return undefined;

  const sends = [];
  while (slice.remainingRefs) {
    const mode = slice.loadUint(8);
    const cell = slice.loadRef();
    sends.push({ mode, cell, message: loadMessageRelaxed(cell.beginParse()) });
  }
  return sends;
}

// A layout other than W5 or v4 is read by trying every cell as a message, so its messages carry no send mode
function findTonInternalMessages(body) {
  const messages = new Map();
  const queue = [body];

  while (queue.length) {
    const cell = queue.shift();
    queue.push(...cell.refs);

    try {
      const message = loadMessageRelaxed(cell.beginParse());
      if (isTonInternalMessage(message)) {
        messages.set(cell.hash().toString('hex'), describeTonMessage(message));
      }
    } catch {
      // Not a message cell
    }
  }

  return [...messages.values()];
}

function isTonInternalMessage(message) {
  return message.info.type === 'internal' && Address.isAddress(message.info.dest);
}

// A gasless send goes through the backend's relayer, which the guard does not stand in for. A passed one counts, even
// one mainnet refuses, as the fixture hides the indexer.
function getIsPublishedRecord(details) {
  return !details.isBlocked && !details.isGasless && !details.isBatchDropped
    && !DROPPED_FAILURE_MODES.has(details.failure);
}

function keepReserveKeyRecords(records, boc, txHash) {
  // The app resends a message it got no answer to, and the chain takes it once
  if (records.some((record) => record.txHash === txHash)) return;
  records.unshift(...readReserveKeyRecords(boc).map((record) => ({ ...record, txHash })));
}

// The self-transfers of a W5 or v4 wallet whose body starts with the reserve key opcode
function readReserveKeyRecords(boc) {
  try {
    const { info, body } = loadMessage(Cell.fromBase64(boc).beginParse());
    return (readTonWalletSends(body) ?? [])
      .filter(({ message }) => isTonInternalMessage(message) && message.info.dest.equals(info.dest)
        && getIsReserveKeyBody(message.body))
      .map(({ message }) => ({ wallet: info.dest, body: message.body }));
  } catch {
    return [];
  }
}

function getIsReserveKeyBody(body) {
  return !body.isExotic && body.bits.length >= 32 && body.beginParse().preloadUint(32) === RESERVE_KEY_OPCODE;
}

/**
 * Toncenter's answer to `GET /api/v3/messages` for the kept records of the queried `source`, newest first, and of its
 * `body_hash` when it names one. A wallet is matched in any address form, and a query without a readable `source`
 * gets none.
 */
function buildReserveKeyLookup(records, query) {
  const bodyHash = query.get('body_hash');
  const messages = records
    .filter(({ wallet, body }) => getIsSameTonAddress(query.get('source'), wallet)
      && (bodyHash === null || body.hash().equals(Buffer.from(bodyHash, 'base64'))))
    .map(({ wallet, body, txHash }) => {
      const raw = wallet.toRawString().toUpperCase();
      return {
        source: raw,
        destination: raw,
        opcode: `0x${RESERVE_KEY_OPCODE.toString(16)}`,
        bounced: false,
        // The hash the app got for the send, as no transaction of it exists
        out_msg_tx_hash: txHash,
        message_content: { hash: body.hash().toString('base64'), body: body.toBoc().toString('base64') },
      };
    });

  return { messages };
}

function getIsSameTonAddress(text, address) {
  try {
    return Address.parse(text).equals(address);
  } catch {
    return false;
  }
}

function describeTonMessage(message, mode) {
  const comment = describeComment(message.body);

  return {
    to: message.info.dest.toRawString(),
    amount: message.info.value.coins.toString(),
    isBounceable: message.info.bounce,
    hasStateInit: Boolean(message.init),
    ...(mode !== undefined && { mode }),
    ...(comment && { comment }),
    jetton: describeJettonTransfer(message.body),
  };
}

function describeJettonTransfer(body) {
  let slice;
  let transfer;
  try {
    slice = body.beginParse();
    if (slice.loadUint(32) !== JETTON_TRANSFER_OP) return undefined;
    slice.skip(64);
    const amount = slice.loadCoins().toString();
    transfer = { to: slice.loadAddress().toRawString(), amount };
  } catch {
    return undefined;
  }

  // The recipient and amount stand on their own when the rest of the body does not read
  try {
    slice.loadMaybeAddress(); // Response destination
    const hasCustomPayload = Boolean(slice.loadMaybeRef());
    const forwardTonAmount = slice.loadCoins().toString();
    const comment = describeComment(slice.loadBit() ? slice.loadRef() : slice.asCell());

    return { ...transfer, forwardTonAmount, hasCustomPayload, ...(comment && { comment }) };
  } catch {
    return transfer;
  }
}

/**
 * The text of a plain comment, joined across its chain of cells, or `isEncrypted` for an encrypted one, whose content
 * stays opaque; `undefined` for an empty body or any other op
 */
function describeComment(cell) {
  try {
    const slice = cell.beginParse();
    if (slice.remainingBits < 32) return undefined;
    const op = slice.loadUint(32);
    if (op === ENCRYPTED_COMMENT_OP) return { isEncrypted: true };
    if (op !== TEXT_COMMENT_OP) return undefined;

    return { text: slice.loadStringTail() };
  } catch {
    return undefined;
  }
}

function describeTronTransaction(transaction) {
  return {
    contracts: transaction.raw_data.contract.map(({ type, parameter }) => ({
      type,
      from: parameter.value.owner_address,
      to: parameter.value.to_address ?? parameter.value.contract_address,
      amount: parameter.value.amount?.toString(),
      data: parameter.value.data,
    })),
  };
}

function describeUtxoTransaction(hex) {
  const transaction = BtcTransaction.fromRaw(Buffer.from(hex, 'hex'), {
    allowUnknownOutputs: true,
    disableScriptCheck: true,
  });
  const outputs = [];
  for (let i = 0; i < transaction.outputsLength; i++) {
    const output = transaction.getOutput(i);
    outputs.push({ script: Buffer.from(output.script).toString('hex'), amount: output.amount.toString() });
  }

  return { id: transaction.id, outputs };
}

function readSolanaTransactionBytes(encoded, encoding = 'base58') {
  return new Uint8Array(encoding === 'base64' ? Buffer.from(encoded, 'base64') : getBase58Encoder().encode(encoded));
}

function describeSolanaTransaction(bytes) {
  const from = readSolanaFeePayer(bytes);
  return from ? { from, ...readSolanaTransfer(bytes) } : {};
}

async function handleControlRequest(req, res, broadcasts, proxiedCounts, {
  fixtures, reserveKeyRecords, fixturesDir, fixtureChains, passTon, passSolana, passEvm, failures, swapRouter,
  backendReads, transport,
}) {
  const url = new URL(req.url, `http://${HOST}`);
  if (url.pathname === '/backend-reads') {
    sendBackendRead(res, backendReads, url.searchParams.get('path'), url.searchParams.get('since'));
    return;
  }

  if (url.pathname === '/fixtures') {
    await handleFixturesRequest(req, res, url, { fixtures, reserveKeyRecords }, fixturesDir, fixtureChains, transport);
    return;
  }

  if (url.pathname === '/failure') {
    await handleFailureRequest(req, res, url, failures);
    return;
  }

  if (url.pathname === '/pass') {
    await handlePassRequest(req, res, { passTon, passSolana, passEvm });
    return;
  }

  if (url.pathname === '/swap-router') {
    await handleSwapRouterRequest(req, res, swapRouter);
    return;
  }

  if (url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(renderBroadcastsPage(broadcasts, proxiedCounts));
    return;
  }

  if (url.pathname === '/link-page') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(renderLinkPage(url.searchParams.get('href') ?? '', url.searchParams.get('open'), url.searchParams.get('title')));
    return;
  }

  if (url.pathname === '/calling-page' || url.pathname === '/calling-page/frame') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(url.pathname === '/calling-page' ? renderCallingPage() : renderCallingFrame());
    return;
  }

  if (url.pathname === '/dapp-page') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(renderDappPage(url.searchParams));
    return;
  }

  if (url.pathname === '/dapp-page/check' && req.method === 'POST') {
    sendJson(res, checkDappAnswer(JSON.parse((await readBody(req)).toString())));
    return;
  }

  if (url.pathname === '/proxied') {
    sendJson(res, proxiedCounts);
    return;
  }

  if (url.pathname !== '/broadcasts') {
    sendJson(res, { error: 'Not found' }, 404);
    return;
  }

  if (req.method === 'DELETE') {
    broadcasts.length = 0;
    for (const chain of Object.keys(proxiedCounts)) delete proxiedCounts[chain];
    sendJson(res, { ok: true });
    return;
  }

  const chain = url.searchParams.get('chain');
  const to = url.searchParams.get('to');
  const matching = broadcasts.filter((broadcast) => (
    (!chain || broadcast.chain === chain) && (!to || isSentTo(broadcast, to))
  ));
  if (url.searchParams.has('emulated')) {
    await Promise.race([
      Promise.all(matching.map((broadcast) => broadcast.emulated)),
      new Promise((resolve) => { setTimeout(resolve, EMULATION_WAIT_MS); }),
    ]);
  }
  // A wallet message can carry transfers to several recipients, so a case checks amounts on these only
  sendJson(res, matching.map(({ emulated, ...broadcast }) => (
    to ? { ...broadcast, toMessages: findMessagesTo(broadcast, to) } : broadcast
  )));
}

// A case compares the screen with what the backend gave the app itself, which a native app's case cannot see, so the
// guard keeps the last successful backend read of each path, within a total size
function keepBackendRead(backendReads, upstream, req, url, status, body) {
  if (upstream.chain !== 'backend' || req.method !== 'GET' || status !== 200 || body.length > MAX_KEPT_READ_BYTES) return;

  // A Map iterates in insertion order, so a path read again moves to the end and the oldest one leaves first
  const key = decodeURIComponent(url.pathname);
  backendReads.delete(key);
  backendReads.set(key, { atMs: Date.now(), path: url.pathname + url.search, body });
  let totalBytes = 0;
  for (const read of backendReads.values()) totalBytes += read.body.length;
  while (totalBytes > MAX_KEPT_READS_BYTES) {
    const [oldestKey, oldest] = backendReads.entries().next().value;
    backendReads.delete(oldestKey);
    totalBytes -= oldest.body.length;
  }
}

// Answers with the last read of `path`, such as `/prices/chart/ton:GRAM` for any period of that chart, if the backend
// served it at or after `since`, in milliseconds since the epoch: a case passes the moment it opened the screen, so a
// read left by an earlier case does not count
function sendBackendRead(res, backendReads, path, since) {
  const read = path ? backendReads.get(path) : undefined;
  if (!read || read.atMs < (Number(since) || 0)) {
    sendJson(res, { error: `The backend has served no ${path ?? 'path'} since ${since ?? 'the start'}` }, 404);
    return;
  }

  let body;
  try {
    body = JSON.parse(read.body.toString());
  } catch {
    sendJson(res, { error: `The backend answered ${read.path} with something other than JSON` }, 502);
    return;
  }
  sendJson(res, { atMs: read.atMs, path: read.path, body });
}

function findMessagesTo(broadcast, to) {
  if (broadcast.chain !== 'ton') return undefined;
  const rawTo = Address.parse(to).toRawString();

  // Refused sends carry no decoded messages
  return (broadcast.details.messages ?? []).filter((message) => message.to === rawTo || message.jetton?.to === rawTo);
}

function isSentTo(broadcast, to) {
  const { chain, details } = broadcast;
  if (chain === 'ton') return findMessagesTo(broadcast, to).length > 0;
  if (chain === 'evm') return details.to?.toLowerCase() === to.toLowerCase();
  if (chain === 'solana') return details.to === to;
  if (chain === 'tron') return Boolean(details.contracts?.some((contract) => contract.to === to));

  return false;
}

async function forward(url, req, res, body, { onResponse, canRetry, readCache }) {
  const { response, isFetched } = await fetchShared(url, req, body, { canRetry, readCache });
  const { status, body: responseBody } = response;

  // Cached answers keep the upstream's CORS headers, so the local ones are applied at reply time
  const headers = buildReplyHeaders(response.headers, req);

  // The app would follow an absolute redirect straight to the real host, bypassing the guard
  const { location } = headers;
  if (location && (new URL(location, url).origin !== url.origin || /^\s*([a-z][\w+.-]*:|[\\/]{2})/i.test(location))) {
    sendJson(res, { error: `Blocked a redirect to ${headers.location}` }, 502);
    return;
  }
  res.writeHead(status, headers);
  res.end(responseBody);
  if (isFetched) onResponse?.(status, responseBody);
}

async function forwardPatchedJson(url, req, res, patch, onResponse) {
  const { status, headers, body: responseBody } = await fetchForwarded(url, req, Buffer.alloc(0), true);
  onResponse(status, responseBody);
  let parsed;
  try {
    parsed = JSON.parse(responseBody.toString());
  } catch {
    parsed = undefined;
  }
  const isPatchable = status < 300 && parsed && typeof parsed === 'object' && !Array.isArray(parsed);
  // A redirect is answered without its `location`, so the app never leaves the guard
  const { location, ...replyHeaders } = buildReplyHeaders(headers, req);
  if (!isPatchable) {
    res.writeHead(status, replyHeaders);
    res.end(responseBody);
    return;
  }
  // The upstream's validators describe its own body, so a cached patched answer is never revalidated against them
  const { etag, 'last-modified': lastModified, ...patchedHeaders } = replyHeaders;
  res.writeHead(status, { ...patchedHeaders, 'content-type': JSON_HEADERS['content-type'], 'cache-control': 'no-store' });
  res.end(JSON.stringify(patch(parsed)));
}

function buildReplyHeaders(upstreamHeaders, req) {
  const isLocalOrigin = getIsLocalOrigin(req.headers.origin);
  const headers = {};
  for (const [name, value] of Object.entries(upstreamHeaders)) {
    if (!(isLocalOrigin && REPLACED_CORS_HEADERS.has(name))) headers[name] = value;
  }
  if (!isLocalOrigin) return headers;

  Object.assign(headers, getCorsHeaders(req.headers.origin));
  // The app waits out a rate limit for as long as `retry-after` says
  const exposed = headers['access-control-expose-headers'];
  headers['access-control-expose-headers'] = exposed ? `${exposed}, retry-after` : 'retry-after';
  return headers;
}

// `isFetched` tells an answer of this request's own from one it shares through the cache
async function fetchShared(url, req, body, { canRetry, readCache }) {
  const fetchResponse = () => fetchForwarded(url, req, body, canRetry);
  return readCache
    ? readCache(buildReadCacheKey(url, req, body), fetchResponse)
    : { response: await fetchResponse(), isFetched: true };
}

async function fetchForwarded(url, req, body, canRetry) {
  const hasBody = !BODYLESS_METHODS.has(req.method);
  const response = await fetchUpstream(url, {
    method: req.method,
    headers: buildForwardHeaders(req.headers),
    body: hasBody ? body : undefined,
    redirect: 'manual',
  }, canRetry);
  const responseBody = Buffer.from(await response.arrayBuffer());

  return { status: response.status, headers: readUpstreamHeaders(response), body: responseBody };
}

function readUpstreamHeaders(response) {
  const headers = {};
  response.headers.forEach((value, name) => {
    if (!HOP_BY_HOP_HEADERS.has(name)) headers[name] = value;
  });
  return headers;
}

function createReadCache(ttlMs) {
  const entries = new Map();

  return async function fetchCached(key, fetchResponse, isRetry = false) {
    const now = Date.now();
    const cached = entries.get(key);
    if (cached && cached.expiresAt > now) {
      const response = await cached.response.catch(() => undefined);
      if (response && isSuccessfulResponse(response)) return { response, isFetched: false };
      // A failed answer is not kept, so the requests that waited for it retry it once together
      if (!isRetry) return fetchCached(key, fetchResponse, true);
      return { response: await cached.response, isFetched: false };
    }

    for (const [otherKey, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(otherKey);
    }
    const entry = { response: fetchResponse(), expiresAt: Infinity };
    entries.set(key, entry);
    let response;
    try {
      response = await entry.response;
    } catch (err) {
      if (entries.get(key) === entry) entries.delete(key);
      throw err;
    }
    if (isSuccessfulResponse(response) && !hasSnapshotTime(response)) {
      entry.expiresAt = Date.now() + ttlMs;
    } else if (entries.get(key) === entry) {
      entries.delete(key);
    }
    return { response, isFetched: true };
  };
}

function buildReadCacheKey(url, req, body) {
  const headers = READ_CACHE_KEY_HEADERS.map((name) => req.headers[name] ?? '');
  // Filtered on the raw query, since re-encoding it would merge a literal `+` with a space
  const query = url.search.slice(1).split('&')
    .filter((param) => !READ_CACHE_IGNORED_PARAMS.includes(param.split('=')[0]))
    .join('&');

  return JSON.stringify([req.method, url.origin + url.pathname, query, ...headers, body.toString()]);
}

// A concurrent request may share such an answer, but a replayed `Date` would later make it look fresh
function hasSnapshotTime({ headers }) {
  return Boolean(headers['x-snapshot-at']);
}

function isSuccessfulResponse({ status, body }) {
  if (status < 200 || status >= 300) return false;
  let parsed;
  try {
    parsed = JSON.parse(body.toString());
  } catch {
    // Chain reads are JSON, so another body is an error page from a proxy or CDN
    return false;
  }
  // JSON-RPC hosts and toncenter report errors, including rate limits, inside a successful HTTP answer
  return [].concat(parsed).every((reply) => !reply?.error && reply?.ok !== false);
}

async function fetchUpstream(url, init, canRetry, retries = RATE_LIMIT_RETRIES) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, init);
    if (response.status !== 429 || !canRetry || attempt === retries) return response;
    await response.arrayBuffer();
    await new Promise((resolve) => setTimeout(resolve, getRateLimitWait(response, attempt)));
  }
}

function getRateLimitWait(response, attempt) {
  const wait = getRetryAfterMs(response.headers.get('retry-after')) ?? 500 * 2 ** attempt;
  // The jitter keeps parallel retries from hitting the upstream in step again
  return Math.min(wait, RATE_LIMIT_MAX_WAIT_MS) + Math.random() * 250;
}

async function handleSwapRouterRequest(req, res, swapRouter) {
  if (req.method === 'POST') {
    const { router } = JSON.parse((await readBody(req)).toString());
    if (router !== null && !SWAP_ROUTERS.has(router)) {
      sendJson(res, { error: `Unknown router: ${router}` }, 400);
      return;
    }
    swapRouter.label = router ?? undefined;
    swapRouter.lastBuild = undefined;
  }
  sendJson(res, { router: swapRouter.label ?? null, lastBuild: swapRouter.lastBuild ?? null });
}

// The router the app asks the backend to build its swap on, the one its quote named
function readSwapBuildRouter(body) {
  try {
    return JSON.parse(body.toString()).dexRouterLabel ?? null;
  } catch {
    return null;
  }
}

function pinSwapEstimate(body, router) {
  const request = JSON.parse(body.toString());

  return Buffer.from(JSON.stringify({ ...request, pinnedProviderLabel: router }));
}

// The wallet whose sends may pass is set once, by the first case that reads it from the app; it never changes after
async function handlePassRequest(req, res, { passTon, passSolana, passEvm }) {
  const request = req.method === 'POST' ? JSON.parse((await readBody(req)).toString()) : undefined;
  const chain = request ? request.chain : new URL(req.url, `http://${HOST}`).searchParams.get('chain');
  if (chain !== undefined && chain !== null && chain !== 'solana' && chain !== 'evm') {
    sendJson(res, { error: `Unknown chain: ${chain}` }, 400);
    return;
  }
  if (chain === 'solana') {
    handleSolanaPassRequest(res, passSolana, request);
    return;
  }
  if (chain === 'evm') {
    handleEvmPassRequest(res, passEvm, request);
    return;
  }
  if (!passTon) {
    sendJson(res, { error: 'The guard passes nothing to mainnet' }, 409);
    return;
  }
  if (req.method === 'POST') {
    const from = Address.parse(request.from);
    if (passTon.from && !passTon.from.equals(from)) {
      sendJson(res, { error: 'Another wallet is already set' }, 409);
      return;
    }
    passTon.from = from;
  }
  sendJson(res, { from: passTon.from?.toRawString(), isDry: passTon.isDry });
}

function handleSolanaPassRequest(res, passSolana, request) {
  if (!passSolana) {
    sendJson(res, { error: 'The guard passes no Solana broadcast to mainnet' }, 409);
    return;
  }
  if (request) {
    const from = readSolanaAddress(request.from);
    if (passSolana.from && passSolana.from !== from) {
      sendJson(res, { error: 'Another wallet is already set' }, 409);
      return;
    }
    passSolana.from = from;
  }
  sendJson(res, { chain: 'solana', from: passSolana.from, isDry: passSolana.isDry });
}

function handleEvmPassRequest(res, passEvm, request) {
  if (!passEvm) {
    sendJson(res, { error: 'The guard passes no EVM broadcast to mainnet' }, 409);
    return;
  }
  if (request) {
    const from = readEvmAddress(request.from);
    if (passEvm.from && passEvm.from !== from) {
      sendJson(res, { error: 'Another wallet is already set' }, 409);
      return;
    }
    passEvm.from = from;
  }
  sendJson(res, { chain: 'evm', from: passEvm.from, isDry: passEvm.isDry });
}

// Each failure is scoped to a comment, so cases running at once against one guard fail only their own broadcasts
async function handleFailureRequest(req, res, url, failures) {
  if (req.method === 'DELETE') {
    const comment = url.searchParams.get('comment');
    removeFailures(failures, (failure) => comment === null || failure.comment === comment);
  }
  if (req.method === 'PUT' || req.method === 'POST') {
    const {
      comment, mode, delayMs, message, ttlMs = DEFAULT_FAILURE_TTL_MS,
    } = JSON.parse((await readBody(req)).toString());
    const isDelayValid = mode !== 'slow' || isTimerDelay(delayMs);
    const isMessageValid = mode !== 'refused' || (typeof message === 'string' && Boolean(message));
    if (
      typeof comment !== 'string' || !comment || !FAILURE_MODES.has(mode) || !isDelayValid || !isMessageValid
      || !isTimerDelay(ttlMs)
    ) {
      sendJson(res, {
        error: 'A failure takes a comment, offline, error, expired, seqno, refused with a message, or slow with a delayMs,'
          + ` and an optional ttlMs, each delay positive and at most ${MAX_TIMER_MS} ms`,
      }, 400);
      return;
    }
    removeFailures(failures, (failure) => failure.comment === comment);
    failures.push({
      comment,
      mode,
      ...(mode === 'slow' && { delayMs }),
      ...(mode === 'refused' && { message }),
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    });
  }

  removeFailures(failures, isFailureExpired);
  sendJson(res, failures);
}

function isTimerDelay(ms) {
  return Number.isInteger(ms) && ms > 0 && ms <= MAX_TIMER_MS;
}

function isFailureExpired(failure) {
  return Date.parse(failure.expiresAt) <= Date.now();
}

function removeFailures(failures, predicate) {
  failures.splice(0, failures.length, ...failures.filter((failure) => !predicate(failure)));
}

/**
 * Wraps a proxy request's handlers so a TON broadcast whose message carries a failure's comment fails as that failure
 * says, and never reaches mainnet. The failure of each broadcast is fixed when the guard first decodes it, so a change
 * to `/failure` leaves the broadcasts in flight as they were.
 */
function withFailures(res, failures, handlers) {
  const failureByHash = new Map();
  const getFailure = (details) => {
    if (!failureByHash.has(details.hash)) {
      failureByHash.set(details.hash, failures.find((failure) => (
        !isFailureExpired(failure) && hasComment(details, failure.comment)
      )));
    }
    return failureByHash.get(details.hash);
  };

  return {
    ...handlers,
    getIsBroadcastDropped: (details) => DROPPED_FAILURE_MODES.has(getFailure(details)?.mode),
    decideTonBroadcast: (boc, details) => (
      getFailure(details) ? 'intercept' : handlers.decideTonBroadcast(boc, details)
    ),
    record: (broadcast) => {
      const failure = getFailure(broadcast.details);
      if (!failure) {
        handlers.record(broadcast);
        return;
      }
      handlers.record({ ...broadcast, details: { ...broadcast.details, failure: failure.mode } });
      holdFailedAnswer(res, failure);
    },
  };
}

function hasComment(details, comment) {
  return (details.messages ?? []).some((message) => (
    message.comment?.text === comment || message.jetton?.comment?.text === comment
  ));
}

/**
 * Replaces the answer to a broadcast: `offline` drops the connection unanswered, `error` answers HTTP 503, `expired`
 * and `seqno` answer HTTP 500 with toncenter's refusal of an expired message or of a taken seqno, `refused` answers
 * HTTP 400 with its `message`, `slow` holds the usual answer for `delayMs`. The
 * whole answer fails, as it would from a host that is down, so a JSON-RPC batch loses its reads too; the app sends one
 * call per request. A batch records each of its sends, and only the first one acts.
 */
function holdFailedAnswer(res, { mode, delayMs, message }) {
  if (failedAnswers.has(res)) return;
  failedAnswers.add(res);
  const answer = { writeHead: res.writeHead.bind(res), end: res.end.bind(res) };
  const held = [];
  let isReleased = false;
  for (const name of Object.keys(answer)) {
    res[name] = (...args) => {
      if (isReleased) return answer[name](...args);
      held.push([name, args]);
      return res;
    };
  }

  if (mode === 'offline') {
    res.socket.destroy();
  } else if (mode === 'error') {
    answer.writeHead(503, JSON_HEADERS);
    answer.end(JSON.stringify({ error: FAILED_ERROR }));
  } else if (mode === 'expired' || mode === 'seqno') {
    answer.writeHead(500, JSON_HEADERS);
    answer.end(JSON.stringify(mode === 'expired' ? EXPIRED_ANSWER : SEQNO_ANSWER));
  } else if (mode === 'refused') {
    answer.writeHead(400, JSON_HEADERS);
    answer.end(JSON.stringify({ ok: false, error: message, code: 400 }));
  } else {
    holdAnswer(res, delayMs, () => {
      isReleased = true;
      for (const [name, args] of held) answer[name](...args);
    });
  }
}

// Answers after the fixture's `delayMs`; `shouldDrop` closes the connection unanswered instead, as `offline` does
function sendFixture(res, fixture, body = fixture.body) {
  const { status = 200, delayMs, shouldDrop } = fixture;
  // Counted when chosen, so a drop and an answer its client gave up on count too
  fixture.matched++;
  const answer = shouldDrop ? () => res.socket.destroy() : () => sendJson(res, body, status);
  if (delayMs) {
    holdAnswer(res, delayMs, answer);
  } else {
    answer();
  }
}

function holdAnswer(res, delayMs, answer) {
  const timer = setTimeout(answer, delayMs);
  timer.unref();
  // The app gives up on a slow answer and closes the connection, which then takes nothing
  res.on('close', () => clearTimeout(timer));
}

async function handleFixturesRequest(
  req, res, url, { fixtures, reserveKeyRecords }, fixturesDir, fixtureChains, transport,
) {
  const scope = url.searchParams.get('scope') ?? undefined;
  if (scope !== undefined && !SCOPE_PATTERN.test(scope)) {
    sendJson(res, { error: `A scope matches ${SCOPE_PATTERN}` }, 400);
    return;
  }
  if (req.method === 'DELETE') {
    removeCaseFixtures(fixtures, reserveKeyRecords, scope);
    if (scope !== undefined) transport.subscribedAtByScope.delete(scope);
  }
  if (req.method === 'POST' || req.method === 'PUT') {
    const name = url.searchParams.get('load');
    const loaded = name ? readNamedFixtures(fixturesDir, name) : undefined;
    if (loaded?.error) {
      sendJson(res, { error: loaded.error }, loaded.status);
      return;
    }
    const added = loaded?.added ?? [].concat(JSON.parse((await readBody(req)).toString()));
    // Found by index, since an invalid fixture may itself be falsy, such as `null` or an empty YAML file
    const invalidIndex = added.findIndex((fixture) => !isValidFixture(fixture, fixtureChains));
    if (invalidIndex !== -1) {
      sendJson(res, {
        error: `Each fixture needs a chain of ${[...fixtureChains].join(', ')}, a path regex and a body unless it`
          + ' drops; method is an uppercase HTTP method, requestBody a regex or a non-empty list of them on a method'
          + ' other than GET or HEAD, status is from 200 to 599, shouldDrop a boolean, delayMs an integer from 0 to'
          + ` ${MAX_TIMER_MS} ms; reserveKeyRecords is true on a ton GET with no fields but chain, method and path;`
          + ' rpcMethod is a read on ton, evm or solana, with a result, an optional rpcParams regex and no fields but'
          + ' chain, method (POST), path and mode',
        fixture: added[invalidIndex] ?? null,
      }, 400);
      return;
    }
    // Only the socket carries the scope: the app's HTTP requests to the guard, from another origin, send no cookie
    if (scope !== undefined && added.some((fixture) => fixture.chain !== 'transport')) {
      sendJson(res, { error: 'Only transport fixtures take a scope' }, 400);
      return;
    }
    if (req.method === 'PUT') removeCaseFixtures(fixtures, reserveKeyRecords, scope);
    added.forEach(({ body }) => fillHyperliquidConnectionId(body));
    // Each one counts from zero, whatever count it was sent with
    fixtures.push(...added.map((fixture) => ({ ...fixture, scope, matched: 0, addedAt: performance.now() })));
  }

  // Cases check that each of their own fixtures answered, which a base one may not have done yet. An app that has
  // subscribed over the transport since a fixture came reads its wallets from there: the fixtures of the transport
  // answer it, and those of the reads it no longer makes (`mode: 'legacy'`) never will; until then, the other way round
  const subscribedAt = transport.subscribedAtByScope.get(scope) ?? -Infinity;
  sendJson(res, fixtures.filter((fixture) => {
    if (fixture.isBase || fixture.scope !== scope) return false;
    const isOverTransport = subscribedAt >= fixture.addedAt;
    return fixture.chain === 'transport' ? isOverTransport : !(fixture.mode === 'legacy' && isOverTransport);
  }).map(({ addedAt: _addedAt, scope: _scope, ...fixture }) => fixture));
}

// The app's `hashHyperliquidL1Action`, which npm scripts cannot import: `.npmrc` turns TypeScript off in Node
function fillHyperliquidConnectionId(body) {
  if (body?.typedData?.primaryType !== 'Agent' || body.typedData.message.connectionId !== ZERO_DIGEST) return;
  // The nonce, then a zero byte for an action without a vault
  const suffix = Buffer.alloc(9);
  suffix.writeBigUInt64BE(BigInt(body.nonce));
  body.typedData.message.connectionId = keccak256(Buffer.concat([encodeMsgpack(body.action), suffix]));
}

function encodeMsgpack(value) {
  if (typeof value === 'boolean') return Buffer.from([value ? 0xc3 : 0xc2]);
  if (Number.isInteger(value) && value >= 0 && value < 2 ** 32) {
    if (value < 2 ** 7) return Buffer.from([value]);
    const size = [1, 2, 4].find((bytes) => value < 2 ** (8 * bytes));
    const bytes = Buffer.alloc(1 + size, 0xcc + Math.log2(size));
    bytes.writeUIntBE(value, 1, size);
    return bytes;
  }
  if (typeof value === 'string' && Buffer.byteLength(value) < 2 ** 8) {
    const bytes = Buffer.from(value);
    return Buffer.concat([Buffer.from(bytes.length < 32 ? [0xa0 + bytes.length] : [0xd9, bytes.length]), bytes]);
  }
  if (value && typeof value === 'object' && Object.keys(value).length < 16) {
    const items = Array.isArray(value) ? value : Object.entries(value).flat();
    const type = Array.isArray(value) ? 0x90 : 0x80;
    return Buffer.concat([Buffer.from([type + Object.keys(value).length]), ...items.map(encodeMsgpack)]);
  }
  throw new Error(`No fixture encoding for ${JSON.stringify(value)}`);
}

// Base fixtures stay for the whole run, so only what cases added goes, and only that of the scope
function removeCaseFixtures(fixtures, reserveKeyRecords, scope) {
  const kept = fixtures.filter((fixture) => fixture.isBase || fixture.scope !== scope);
  fixtures.splice(0, fixtures.length, ...kept);
  // The records answer only an unscoped fixture
  if (scope === undefined) reserveKeyRecords.splice(0);
}

function readSocketScope(cookie = '') {
  const scope = new RegExp(`(?:^|;\\s*)${SCOPE_COOKIE}=([^;]*)`).exec(cookie)?.[1];
  return scope && SCOPE_PATTERN.test(scope) ? scope : undefined;
}

function readNamedFixtures(fixturesDir, name) {
  const base = path.resolve(fixturesDir, name);
  if (!base.startsWith(path.resolve(fixturesDir) + path.sep)) {
    return { error: 'Fixture name escapes the fixtures folder', status: 400 };
  }
  const file = FIXTURE_FILE_EXTENSIONS.map((extension) => base + extension).find(fs.existsSync);
  if (!file) return { error: `No ${name}.yaml or ${name}.json in the fixtures folder`, status: 404 };
  return { added: [].concat(readFixtureFile(file)) };
}

function readFixtureFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  // The core schema keeps a date such as `2026-01-01` a string, as the server's JSON would send it
  return file.endsWith('.json') ? JSON.parse(text) : yaml.load(text, { schema: yaml.CORE_SCHEMA });
}

function isValidFixture(fixture, fixtureChains) {
  if (!fixture || typeof fixture !== 'object') return false;
  const {
    chain, path: pattern, method, requestBody, status, delayMs, shouldDrop = false, mode,
  } = fixture;
  if ('reserveKeyRecords' in fixture) {
    return fixture.reserveKeyRecords === true && chain === 'ton' && fixtureChains.has(chain)
      && (method ?? 'GET') === 'GET' && isRegex(pattern)
      && Object.keys(fixture).every((field) => RESERVE_KEY_FIXTURE_FIELDS.has(field));
  }
  if (chain === 'transport') return fixtureChains.has(chain) && isValidTransportFixture(fixture);
  if (mode !== undefined && mode !== 'legacy') return false;
  if ('rpcMethod' in fixture) return fixtureChains.has(chain) && isValidRpcFixture(fixture);

  // A chain or method that no request carries, such as `Backend` or `post`, would never match
  return fixtureChains.has(chain) && (method === undefined || http.METHODS.includes(method)) && isRegex(pattern)
    && typeof shouldDrop === 'boolean' && (shouldDrop || 'body' in fixture)
    && (requestBody === undefined || (!BODYLESS_METHODS.has(method ?? 'GET') && isRequestBodyPattern(requestBody)))
    && (status === undefined || (Number.isInteger(status) && status >= 200 && status <= 599))
    && (delayMs === undefined || delayMs === 0 || isTimerDelay(delayMs));
}

function isValidRpcFixture(fixture) {
  const {
    chain, path: pattern, method, rpcMethod, rpcParams,
  } = fixture;
  return chain in RPC_SEND_METHODS && (method ?? 'POST') === 'POST' && isRegex(pattern)
    && typeof rpcMethod === 'string' && rpcMethod !== '' && !isJsonRpcSend(chain, { method: rpcMethod })
    && (rpcParams === undefined || isRegex(rpcParams)) && 'result' in fixture
    && Object.keys(fixture).every((field) => RPC_FIXTURE_FIELDS.has(field));
}

// One regex, or a list of them that must all match
function isRequestBodyPattern(requestBody) {
  const patterns = [].concat(requestBody);
  return patterns.length > 0 && patterns.every(isRegex);
}

// An invalid `path` would fail every request its upstream gets
function isRegex(pattern) {
  try {
    return typeof pattern === 'string' && Boolean(new RegExp(pattern));
  } catch {
    return false;
  }
}

// Every app builds a DEX swap from its quote, whose minimum amount and DEX a CEX build never carries; a build that names
// an exchange, or whose body the guard cannot read, is taken for a CEX one, as is one with a repeated key, which
// `JSON.parse` reads as its last value and the upstream may read as its first
function isDexSwapBuild(body) {
  const text = body.toString().replace(/^﻿/, '');
  let request;
  try {
    request = JSON.parse(text);
  } catch {
    return false;
  }
  // A build naming a swap route's hop (`operation`) claims that hop at the backend, which a read never does
  return Boolean(request) && !hasDuplicateKey(text) && !request.cexLabel
    && (request.operation === undefined || request.operation === null)
    && ((request.toMinAmount !== undefined && request.toMinAmount !== null) || Boolean(request.dexLabel));
}

function findFixture(fixtures, chain, method, url, body) {
  const target = url.pathname + url.search;
  // A body may carry a signed transaction, so it is only tested here: no part of it is kept, logged or returned
  const text = body.toString().replace(/^\uFEFF/, '');
  // The latest fixture wins, so a case can override a shared one for a single state
  return fixtures.findLast((fixture) => (
    !fixture.rpcMethod && fixture.chain === chain && (fixture.method ?? 'GET') === method
    && new RegExp(fixture.path).test(target) && isRequestBodyMatched(fixture.requestBody, text)
  ));
}

// The fixture that answers each call of the body that has one, sends never among them
function findRpcFixtures(fixtures, chain, url, rpc) {
  const target = url.pathname + url.search;
  const candidates = fixtures.filter((fixture) => (
    fixture.rpcMethod && fixture.chain === chain && new RegExp(fixture.path).test(target)
  ));
  const matches = [].concat(rpc).filter((call) => call && !isJsonRpcSend(chain, call)).map((call) => {
    const params = JSON.stringify(call.params ?? null);
    return [call, candidates.findLast(({ rpcMethod, rpcParams }) => (
      rpcMethod === call.method && (rpcParams === undefined || new RegExp(rpcParams).test(params))
    ))];
  });
  return new Map(matches.filter(([, fixture]) => fixture));
}

// A fixture with `requestBody` never matches a request without a body, even when its pattern matches an empty one
function isRequestBodyMatched(requestBody, text) {
  return requestBody === undefined
    || (Boolean(text) && [].concat(requestBody).every((pattern) => new RegExp(pattern).test(text)));
}

function buildForwardHeaders(headers) {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !HOP_BY_HOP_HEADERS.has(name)));
}

function parseJsonRpc(body) {
  try {
    const parsed = JSON.parse(body.toString().replace(/^\uFEFF/, ''));
    // Every batch member is checked, so a send behind a malformed first item is still found
    const isCall = (call) => call && typeof call.method === 'string';
    return (Array.isArray(parsed) ? parsed.some(isCall) : isCall(parsed)) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function getRetryAfterMs(value) {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(seconds, 0) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(date - Date.now(), 0);
}

function getIsLocalOrigin(origin) {
  return Boolean(origin) && LOCAL_ORIGIN_REGEX.test(origin);
}

function getCorsHeaders(origin) {
  return { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', vary: 'Origin' };
}

function sendPreflight(req, res) {
  res.writeHead(204, {
    ...getCorsHeaders(req.headers.origin),
    'access-control-allow-methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': req.headers['access-control-request-headers'] || '*',
    'access-control-max-age': '600',
  });
  res.end();
}

function sendJson(res, data, status = 200) {
  res.writeHead(status, JSON_HEADERS);
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function holdSocket(heldSockets, socket, closeSocket) {
  heldSockets.add(closeSocket);
  socket.on('close', () => heldSockets.delete(closeSocket));
}

// The app opens its chain and backend sockets as `wss:` whatever the scheme of the host it was built with, so each
// port also takes TLS, told apart by the first byte a client sends
function acceptTls(server, tlsOptions, heldSockets) {
  const [handleConnection] = server.listeners('connection');
  const secureServer = tls.createServer(tlsOptions, (socket) => handleConnection.call(server, socket));
  server.removeAllListeners('connection');
  server.on('connection', (socket) => {
    // `http.Server` keeps sockets half-open and only its own listener ends them on a client FIN
    socket.allowHalfOpen = false;
    const destroy = () => socket.destroy();
    holdSocket(heldSockets, socket, destroy);
    socket.on('error', destroy);
    socket.once('data', (chunk) => {
      socket.off('error', destroy);
      socket.pause();
      socket.unshift(chunk);
      if (chunk[0] === TLS_HANDSHAKE_RECORD) {
        // A TLS socket reads what is buffered itself, and a resumed one would let it flow past
        secureServer.emit('connection', socket);
      } else {
        handleConnection.call(server, socket);
        socket.resume();
      }
    });
  });
}

/** A self-signed certificate, which only a browser context that ignores HTTPS errors accepts, or `undefined` */
function getTlsOptions() {
  if (tlsOptionsCache !== undefined) return tlsOptionsCache || undefined;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'broadcast-guard-tls-'));
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', `/CN=${HOST}`,
      '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'),
    ], { stdio: 'ignore' });
    tlsOptionsCache = {
      key: fs.readFileSync(path.join(dir, 'key.pem')),
      cert: fs.readFileSync(path.join(dir, 'cert.pem')),
    };
  } catch (err) {
    console.warn(`No certificate for the app's wss: sockets, which keep failing: ${err.message}`);
    tlsOptionsCache = false;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return tlsOptionsCache || undefined;
}

function listen(port, handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(port, HOST, () => resolve(server));
  });
}

/**
 * Reads the limits under which TON broadcasts from one wallet reach mainnet, or `undefined` when nothing may pass.
 * The wallet comes from `BROADCAST_GUARD_PASS_TON_FROM` or, with `BROADCAST_GUARD_PASS_TON=1`, from the first
 * `POST /pass`; until then, nothing passes. With `BROADCAST_GUARD_PASS_TON_DRY=1` it decides as usual but sends nothing,
 * recording what would have passed with `isDry`.
 * `maxJettonUnits` caps each jetton transfer and `maxBurnUnits` each burn, in the jetton's own smallest units; an unset
 * one allows none.
 */
export function getPassTonPolicy(env) {
  if (!env.BROADCAST_GUARD_PASS_TON_FROM && env.BROADCAST_GUARD_PASS_TON !== '1') return undefined;

  const maxCount = Number(env.BROADCAST_GUARD_PASS_TON_MAX_COUNT);
  if (!Number.isInteger(maxCount) || maxCount < 1) {
    throw new Error('BROADCAST_GUARD_PASS_TON_MAX_COUNT must be a positive integer');
  }
  if (!/^\d+$/.test(env.BROADCAST_GUARD_PASS_TON_MAX_NANOTON ?? '')) {
    throw new Error('BROADCAST_GUARD_PASS_TON_MAX_NANOTON must be a number of nanotons');
  }

  return {
    from: env.BROADCAST_GUARD_PASS_TON_FROM ? Address.parse(env.BROADCAST_GUARD_PASS_TON_FROM) : undefined,
    maxNanoton: BigInt(env.BROADCAST_GUARD_PASS_TON_MAX_NANOTON),
    maxJettonUnits: readUnits(env.BROADCAST_GUARD_PASS_TON_MAX_JETTON_UNITS),
    maxBurnUnits: readUnits(env.BROADCAST_GUARD_PASS_TON_MAX_BURN_UNITS),
    maxCount,
    isDry: env.BROADCAST_GUARD_PASS_TON_DRY === '1',
  };
}

export function getDefaultUpstreams(env) {
  return [
    { env: ['TONCENTER_MAINNET_URL'], port: 8791, target: 'https://toncenter.mytonwallet.org', chain: 'ton' },
    { env: ['TONAPIIO_MAINNET_URL'], port: 8792, target: 'https://tonapiio.mytonwallet.org', chain: 'ton' },
    { env: ['TRON_MAINNET_API_URL'], port: 8793, target: 'https://tronapi.mytonwallet.org', chain: 'tron' },
    {
      env: ['SOLANA_MAINNET_RPC_URL', 'SOLANA_MAINNET_API_URL'],
      port: 8794,
      target: 'https://solanaapi.mytonwallet.org',
      chain: 'solana',
    },
    { env: ['EVM_MAINNET_RPC_URL'], port: 8795, target: 'https://evmapi.mytonwallet.org', chain: 'evm' },
    { env: ['UTXO_MAINNET_RPC_URL'], port: 8796, target: 'https://utxoapi.mytonwallet.org', chain: 'utxo' },
    {
      env: ['BRILLIANT_API_BASE_URL'], port: 8797, target: env.BROADCAST_GUARD_BACKEND_URL || DEFAULT_BACKEND_URL, chain: 'backend',
    },
    // Read-only, proxied so fixtures can show the Portfolio tab's empty and error states
    {
      env: ['PORTFOLIO_API_URL'], envPath: '/api', port: 8799, target: 'https://api-portfolio.mywallet.io', chain: 'portfolio',
    },
    // 8800 is the Agent proxy's (tests/scripts/agentV2/e2eServer.mjs). Read-only too: Futures' positions, balances and
    // activity, which `POST /info` reads by its body's `type`, and the order books and prices of its `/ws` socket
    { env: ['HYPERLIQUID_INFO_URL'], envPath: '/info', port: 8801, target: 'https://api.hyperliquid.xyz', chain: 'hyperliquid' },
    ...getAddonBuildConfigs().flatMap(({ broadcastGuard }) => broadcastGuard?.upstreams ?? []),
  ];
}

function getEnvLines(upstreams) {
  return upstreams.flatMap((upstream) => upstream.env.map(
    (name) => `${name}=http://${HOST}:${upstream.port}${upstream.envPath ?? ''}`,
  ));
}
