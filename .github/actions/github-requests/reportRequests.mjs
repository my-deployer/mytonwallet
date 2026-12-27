import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

const TOP_ROUTE_COUNT = 5;
const JOB_TOKEN_NAME = 'job';

// One notice per job, which its title lets a reader find among the run's annotations
export async function reportRequests({ core, logPath, jobToken }) {
  // Without the directory of `start` nothing was counted, which is not zero requests
  if (!existsSync(dirname(logPath))) return;

  const jobTokenHash = hashAuthorization(formatAuthorization(jobToken));
  const entries = existsSync(logPath)
    ? readFileSync(logPath, 'utf8').split('\n').map(parseEntry).filter(Boolean)
      .map((entry) => (entry.token === jobTokenHash ? { ...entry, token: JOB_TOKEN_NAME } : entry))
    : [];
  const topRoutes = [...countBy(entries, ({ route }) => route)]
    .sort(([, a], [, b]) => b - a)
    .slice(0, TOP_ROUTE_COUNT);
  // A 304 costs nothing against the quota
  const notModifiedCount = entries.filter(({ status }) => status === 304).length;
  const resources = formatCounts(countBy(entries, ({ resource }) => resource ?? 'unknown'));
  const tokens = formatCounts(countBy(entries, ({ token }) => token ?? 'none'));
  const lowestRemaining = formatLowestRemaining(entries);

  core.notice(
    `${entries.length} requests, ${notModifiedCount} of them 304; ${resources}; tokens ${tokens}; `
    + `lowest remaining ${lowestRemaining}; top ${topRoutes.map(([route, count]) => `${route}=${count}`).join(', ')}`,
    { title: 'GitHub API requests' },
  );

  await core.summary
    .addHeading('GitHub API requests', 3)
    .addRaw(`${entries.length} requests, ${notModifiedCount} of them 304; ${resources}; tokens ${tokens}; `
      + `lowest remaining ${lowestRemaining}`, true)
    .addTable([
      [{ data: 'Route', header: true }, { data: 'Requests', header: true }],
      ...topRoutes.map(([route, count]) => [route, String(count)]),
    ])
    .write();
}

// The `authorization` header as Octokit sends it: `bearer` before a token with a JWT's three dot-separated parts, as a
// stateless installation token `ghs_<app id>_<JWT>` has
function formatAuthorization(token) {
  return `${token.split('.').length === 3 ? 'bearer' : 'token'} ${token}`;
}

// The hash `countRequests.mjs` takes of the `authorization` header
function hashAuthorization(authorization) {
  return createHash('sha256').update(authorization).digest('hex').slice(0, 8);
}

// A process killed while appending leaves a broken last line
function parseEntry(line) {
  try {
    return line ? JSON.parse(line) : undefined;
  } catch {
    return undefined;
  }
}

// Each resource of each token has a quota of its own
function formatLowestRemaining(entries) {
  const lowest = new Map();
  for (const { resource, token, remaining } of entries) {
    if (remaining === undefined) continue;

    const key = `${resource ?? 'unknown'}/${token ?? 'none'}`;
    lowest.set(key, Math.min(lowest.get(key) ?? Infinity, remaining));
  }
  return formatCounts(lowest) || '-';
}

function countBy(items, readKey) {
  const counts = new Map();
  for (const item of items) {
    const key = readKey(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function formatCounts(counts) {
  return [...counts].map(([key, count]) => `${key}=${count}`).join(' ');
}
