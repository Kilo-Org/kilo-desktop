import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const apiBase = 'https://eu.infisical.com';
const projectId = '8cf601df-1c5a-4c8f-9e21-7e9af6728b06';
const environment = 'production';
const repository = 'Kilo-Org/kilo-desktop';
const scopeIds = new Map([
  ['preview', '25597734132'],
  ['production', '25603134396'],
]);
const writerName = 'STEP1_WRITER_TOKEN';
const names = [
  'OSX_BUILD_CERTIFICATE_BASE64',
  'OSX_P12_PASSWORD',
  'OSX_NOTARIZATION_KEY',
  'OSX_NOTARIZATION_KEY_ID',
  'OSX_NOTARIZATION_KEY_ISSUER',
  'SENTRY_AUTH_TOKEN',
];

function ghApi(args) {
  return execFileSync('gh', ['api', '--hostname', 'github.com', ...args], {
    encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function checkDesktopScope(scope, { api = ghApi, log = console.log } = {}) {
  const expected = scopeIds.get(scope);
  if (!expected) {
    log('Invalid Desktop export scope');
    return false;
  }
  const repo = `repos/${repository}`;
  const environment = `${repo}/environments/${scope}`;
  try {
    if (api([environment, '--jq', '.id']).trim() !== expected) {
      log(`Desktop preflight: unexpected environment ID for ${scope}`);
      return false;
    }
    const list = path => new Set(api([path, '--paginate', '--jq', '.secrets[].name']).trim().split('\n'));
    const local = list(`${environment}/secrets`);
    const repositoryNames = list(`${repo}/actions/secrets`);
    const visibleOrgNames = list(`${repo}/actions/organization-secrets`);
    let ok = true;
    for (const name of [...names, writerName]) {
      if (!local.has(name)) {
        log(`Desktop preflight: missing environment secret ${name}`);
        ok = false;
      }
      if (repositoryNames.has(name) || visibleOrgNames.has(name)) {
        log(`Desktop preflight: forbidden repository or organization fallback for ${name}`);
        ok = false;
      }
    }
    if (ok) log(`Desktop preflight: ${scope} environment ${expected}, all required names are environment-only`);
    return ok;
  } catch {
    log('Desktop preflight: GitHub names-only inventory request failed');
    return false;
  }
}

function inputProblem(value) {
  if (!value) return 'missing_source';
  const storedForm = value.endsWith('\n') ? `${value.trim()}\n` : value.trim();
  if (storedForm !== value || Buffer.byteLength(value) > 65_536 || /\$\{[a-zA-Z0-9_.-]+\}/.test(value)) {
    return 'unsupported_source';
  }
}

async function request(fetchImpl, sleep, token, method, path, body) {
  for (let attempt = 0; attempt < 5; attempt++) {
    let response;
    try {
      response = await fetchImpl(`${apiBase}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
      if (response.status !== 429 && response.status < 500) {
        // Only successful replies need parsing. Error bodies can contain request data.
        return { status: response.status, json: response.status === 200 ? await response.json() : undefined };
      }
    } catch (error) {
      // Invalid JSON is not a transient transport failure.
      if (error instanceof SyntaxError) return {};
    } finally {
      if (response?.body && !response.bodyUsed) void response.body.cancel().catch(() => {});
    }
    if (attempt < 4) await sleep((response?.status === 429 ? 5000 : 1000) * 2 ** attempt);
  }
  return {};
}

export async function exportDesktop(env, { fetchImpl = fetch, sleep = delay, log = console.log } = {}) {
  const scope = env.EXPORT_SCOPE;
  const scopeId = scopeIds.get(scope);
  if (!scopeId) {
    log('Invalid Desktop export scope');
    return false;
  }
  const secretPath = `/migration-temp/ci/repo-1428884203-env-${scopeId}`;
  const token = env[writerName];
  const receipt = (name, outcome, reason) => log(JSON.stringify({ source: 'github-actions', scope, name, outcome, reason }));
  const inputs = names.map(name => ({ name, reason: inputProblem(env[name]) }));
  if (!token || inputs.some(({ reason }) => reason)) {
    for (const { name, reason } of inputs) {
      receipt(name, 'failed', reason ?? (!token ? 'missing_writer' : 'incomplete_scope'));
    }
    return false;
  }

  let complete = true;
  const destination = { projectId, environment, secretPath, type: 'shared' };
  const query = new URLSearchParams({
    ...destination,
    viewSecretValue: 'true',
    expandSecretReferences: 'false',
    includeImports: 'false',
  });
  for (const name of names) {
    const path = `/api/v4/secrets/${name}`;
    const value = env[name];
    const created = await request(fetchImpl, sleep, token, 'POST', path, JSON.stringify({ ...destination, secretValue: value }));
    const didCreate = created.status === 200 && created.json?.secret?.secretKey === name && !Object.hasOwn(created.json, 'approval');
    let outcome = 'failed';
    if (didCreate || created.status === 400) {
      const readback = await request(fetchImpl, sleep, token, 'GET', `${path}?${query}`);
      const stored = readback.json?.secret;
      if (readback.status === 200 && stored?.secretKey === name && stored.secretValueHidden !== true && typeof stored.secretValue === 'string') {
        if (stored.secretValue === value) outcome = didCreate ? 'created_equal' : 'exists_equal';
        else if (!didCreate) outcome = 'exists_differs';
      }
    }
    receipt(name, outcome);
    if (outcome === 'failed' || outcome === 'exists_differs') complete = false;
  }
  return complete;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [, , command, scope, ...extra] = process.argv;
    if (command === '--preflight' && extra.length === 0) {
      process.exitCode = checkDesktopScope(scope) ? 0 : 1;
    } else if (command === undefined) {
      process.exitCode = (await exportDesktop(process.env)) ? 0 : 1;
    } else {
      console.error('Usage: step1-export-desktop-secrets.mjs [--preflight preview|production]');
      process.exitCode = 1;
    }
  } catch {
    console.error('Desktop export failed');
    process.exitCode = 1;
  }
}
