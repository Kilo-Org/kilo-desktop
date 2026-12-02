import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { checkDesktopScope, exportDesktop } from './step1-export-desktop-secrets.mjs';

const values = {
  OSX_BUILD_CERTIFICATE_BASE64: 'synthetic-certificate',
  OSX_P12_PASSWORD: 'synthetic-password',
  OSX_NOTARIZATION_KEY: 'synthetic\nmultiline\nkey\n',
  OSX_NOTARIZATION_KEY_ID: 'synthetic-key-id',
  OSX_NOTARIZATION_KEY_ISSUER: 'synthetic-issuer',
  SENTRY_AUTH_TOKEN: 'synthetic-telemetry',
};
const env = { ...values, EXPORT_SCOPE: 'preview', STEP1_WRITER_TOKEN: 'synthetic-writer' };

test('missing source or writer prevents any network request, with a names-only receipt', async () => {
  for (const [name, reason] of [['OSX_P12_PASSWORD', 'missing_source'], ['STEP1_WRITER_TOKEN', 'missing_writer']]) {
    const rows = [];
    let attempted = false;
    const ok = await exportDesktop({ ...env, [name]: '' }, {
      log: line => rows.push(JSON.parse(line)),
      fetchImpl: () => { attempted = true; throw new Error('unexpected network request'); },
      sleep: async () => {},
    });
    assert.equal(ok, false);
    assert.equal(attempted, false);
    assert.deepEqual(rows, Object.keys(values).map(key => ({
      source: 'github-actions', scope: 'preview', name: key, outcome: 'failed',
      reason: name === 'STEP1_WRITER_TOKEN' || key === name ? reason : 'incomplete_scope',
    })));
  }
});

for (const [scope, id] of [['preview', '25597734132'], ['production', '25603134396']]) {
  test(`${scope}: create, equal replay and conflict without overwrite`, async t => {
    const store = new Map();
    const traffic = [];
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const name = url.pathname.split('/').at(-1);
      const method = req.method;
      let destination;
      if (method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        destination = JSON.parse(body);
      } else {
        destination = Object.fromEntries(url.searchParams);
      }
      traffic.push({ method, name, destination, auth: req.headers.authorization, path: url.pathname });
      res.setHeader('Content-Type', 'application/json');
      if (method === 'POST' && store.has(name)) {
        res.statusCode = 400;
        res.end(JSON.stringify({ invalid: 'synthetic-error-with-sensitive-content' }));
        return;
      }
      if (method === 'POST') store.set(name, destination.secretValue);
      res.end(JSON.stringify({ secret: { secretKey: name, secretValue: store.get(name) } }));
    });
    server.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const rows = [];
    const options = {
      fetchImpl: (target, init) => {
        const url = new URL(target);
        assert.equal(url.origin, 'https://eu.infisical.com');
        assert.equal(init.redirect, 'manual');
        return fetch(`${origin}${url.pathname}${url.search}`, init);
      },
      sleep: async () => {},
      log: line => rows.push(JSON.parse(line)),
    };
    const copy = source => exportDesktop({ ...env, ...source, EXPORT_SCOPE: scope }, options);
    assert.equal(await copy({}), true);
    assert.equal(await copy({}), true);
    assert.equal(await copy({ SENTRY_AUTH_TOKEN: 'different-synthetic-token' }), false);
    assert.deepEqual(Object.fromEntries(store), values);
    const expected = outcome => Object.keys(values).map(name => ({ source: 'github-actions', scope, name, outcome }));
    assert.deepEqual(rows, [
      ...expected('created_equal'), ...expected('exists_equal'),
      ...expected('exists_equal').map(row => row.name === 'SENTRY_AUTH_TOKEN' ? { ...row, outcome: 'exists_differs' } : row),
    ]);
    assert.equal(traffic.length, 36);
    for (const [i, { method, name, destination, auth, path }] of traffic.entries()) {
      assert.equal(method, i % 2 === 0 ? 'POST' : 'GET');
      assert.equal(auth, 'Bearer synthetic-writer');
      assert.equal(path, `/api/v4/secrets/${name}`);
      assert.equal(destination.secretPath, `/migration-temp/ci/repo-1428884203-env-${id}`);
      assert.equal(destination.environment, 'production');
      assert.equal(destination.type, 'shared');
      if (method === 'GET') {
        assert.equal(destination.viewSecretValue, 'true');
        assert.equal(destination.expandSecretReferences, 'false');
        assert.equal(destination.includeImports, 'false');
      }
    }
  });
}

test('a successful create followed by unequal readback fails with a names-only receipt', async () => {
  const rows = [];
  const created = new Map();
  const ok = await exportDesktop(env, {
    fetchImpl: async (target, { method, body }) => {
      const name = new URL(target).pathname.split('/').at(-1);
      if (method === 'POST') created.set(name, JSON.parse(body).secretValue);
      const secretValue = method === 'GET' && name === 'SENTRY_AUTH_TOKEN'
        ? 'synthetic-readback-mismatch'
        : created.get(name);
      return Response.json({ secret: { secretKey: name, secretValue } });
    },
    log: line => rows.push(JSON.parse(line)),
  });
  assert.equal(ok, false);
  assert.deepEqual(Object.fromEntries(created), values);
  assert.deepEqual(rows, Object.keys(values).map(name => ({
    source: 'github-actions', scope: 'preview', name,
    outcome: name === 'SENTRY_AUTH_TOKEN' ? 'failed' : 'created_equal',
  })));
});

test('operator preflight requires exact environment provenance and fails closed on unavailable inventory', () => {
  const repo = 'repos/Kilo-Org/kilo-desktop';
  const scope = `${repo}/environments/preview`;
  const good = new Map([
    [scope, '25597734132'],
    [`${scope}/secrets`, Object.keys(env).filter(name => name !== 'EXPORT_SCOPE').join('\n')],
    [`${repo}/actions/secrets`, 'ANACONDA_PACKAGES_TOKEN'],
    [`${repo}/actions/organization-secrets`, 'UNRELATED_SECRET'],
  ]);
  const run = changes => {
    const responses = new Map([...good, ...changes]);
    const messages = [];
    const result = checkDesktopScope('preview', {
      api: ([path, ...flags]) => {
        assert.deepEqual(flags, path === scope ? ['--jq', '.id'] : ['--paginate', '--jq', '.secrets[].name']);
        if (!responses.has(path) || responses.get(path) === null) throw new Error('synthetic-private-provider-error');
        return responses.get(path);
      },
      log: line => messages.push(line),
    });
    return [result, messages];
  };
  assert.deepEqual(run([]), [true, ['Desktop preflight: preview environment 25597734132, all required names are environment-only']]);
  assert.deepEqual(run([[scope, '123']]), [false, ['Desktop preflight: unexpected environment ID for preview']]);
  assert.deepEqual(run([[`${scope}/secrets`, Object.keys(values).join('\n')]]), [false, ['Desktop preflight: missing environment secret STEP1_WRITER_TOKEN']]);
  for (const suffix of ['secrets', 'organization-secrets']) {
    assert.deepEqual(run([[`${repo}/actions/${suffix}`, 'SENTRY_AUTH_TOKEN']]), [false, ['Desktop preflight: forbidden repository or organization fallback for SENTRY_AUTH_TOKEN']]);
    assert.deepEqual(run([[`${repo}/actions/${suffix}`, null]]), [false, ['Desktop preflight: GitHub names-only inventory request failed']]);
  }
});
