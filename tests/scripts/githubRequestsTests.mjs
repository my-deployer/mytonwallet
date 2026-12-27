import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { reportRequests } from '../../.github/actions/github-requests/reportRequests.mjs';

const JOB_TOKEN = 'ghs_job';
// The first 8 hex of the SHA-256 of `token ghs_job`, the header Octokit sends with it
const JOB_TOKEN_HASH = '4d453a43';
const STATELESS_JOB_TOKEN = 'ghs_1_aaa.bbb.ccc';
// Of `bearer ghs_1_aaa.bbb.ccc`, as Octokit sends a token with a JWT's three parts
const STATELESS_JOB_TOKEN_HASH = '6a9e8ca9';
const APP_TOKEN_HASH = '0a1b2c3d';
const JOBS_ROUTE = 'GET /repos/:repo/actions/runs/:id/jobs';
const RUN_ROUTE = 'GET /repos/:repo/actions/runs/:id';
const ENTRIES = [
  { route: JOBS_ROUTE, status: 200, resource: 'core', remaining: 990, token: JOB_TOKEN_HASH },
  { route: JOBS_ROUTE, status: 304, resource: 'core', remaining: 4990, token: APP_TOKEN_HASH },
  { route: RUN_ROUTE, status: 200, resource: 'core', remaining: 4989, token: APP_TOKEN_HASH },
];

async function report(t, entries, jobToken) {
  const dir = mkdtempSync(join(tmpdir(), 'github-requests-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const logPath = join(dir, 'requests.jsonl');
  writeFileSync(logPath, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
  const notices = [];
  const summary = {
    addHeading: () => summary, addRaw: () => summary, addTable: () => summary, write: async () => {},
  };
  await reportRequests({ core: { notice: (message) => notices.push(message), summary }, logPath, jobToken });
  return notices;
}

const EXPECTED_NOTICE = `3 requests, 1 of them 304; core=3; tokens job=1 ${APP_TOKEN_HASH}=2; `
  + `lowest remaining core/job=990 core/${APP_TOKEN_HASH}=4989; top ${JOBS_ROUTE}=2, ${RUN_ROUTE}=1`;

test('the notice names the job token, apart from the App token', async (t) => {
  assert.deepEqual(await report(t, ENTRIES, JOB_TOKEN), [EXPECTED_NOTICE]);
});

test('the notice names a stateless job token, which Octokit sends as a bearer token', async (t) => {
  const entries = ENTRIES.map((entry) => (
    entry.token === JOB_TOKEN_HASH ? { ...entry, token: STATELESS_JOB_TOKEN_HASH } : entry
  ));
  assert.deepEqual(await report(t, entries, STATELESS_JOB_TOKEN), [EXPECTED_NOTICE]);
});
