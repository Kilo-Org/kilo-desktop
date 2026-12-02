import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const apiBase = 'https://eu.infisical.com';
const projectId = '8cf601df-1c5a-4c8f-9e21-7e9af6728b06';
const environment = 'production';
const paths = new Map([
  ['preview', '/migration-temp/ci/repo-1428884203-env-25597734132'],
  ['production', '/migration-temp/ci/repo-1428884203-env-25603134396'],
]);
const names = [
  'OSX_BUILD_CERTIFICATE_BASE64',
  'OSX_P12_PASSWORD',
  'OSX_NOTARIZATION_KEY',
  'OSX_NOTARIZATION_KEY_ID',
  'OSX_NOTARIZATION_KEY_ISSUER',
  'SENTRY_AUTH_TOKEN',
];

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
  const secretPath = paths.get(scope);
  if (!secretPath) {
    log('Invalid Desktop export scope');
    return false;
  }
  const token = env.STEP1_WRITER_TOKEN;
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
    process.exitCode = (await exportDesktop(process.env)) ? 0 : 1;
  } catch {
    console.error('Desktop export failed');
    process.exitCode = 1;
  }
}
