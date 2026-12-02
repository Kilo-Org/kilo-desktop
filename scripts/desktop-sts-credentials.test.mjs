import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { EOL, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = fileURLToPath(
	new URL("../.github/actions/kilo-credentials/kilo-credentials.mjs", import.meta.url),
);
const workload = "ci-desktop-fixture";
const requestToken = "fixture-request-token";
const oidcToken = "fixture.header.signature";
const notarizationKey =
	"-----BEGIN FIXTURE KEY-----\nline%0Awith%characters\r\n-----END FIXTURE KEY-----\n";
const password = "synthetic-password";
const unused = "not-a-requested-secret";
const bundle = {
	status: "ok",
	workload,
	environment: "production",
	stale: false,
	missing: [],
	secrets: {
		OSX_NOTARIZATION_KEY: { value: notarizationKey, version: 1 },
		OSX_P12_PASSWORD: { value: password, version: 1 },
		UNUSED: { value: unused, version: 1 },
	},
};

function runExchange({ response = bundle, status = 200, oidc = { value: oidcToken } } = {}) {
	const directory = mkdtempSync(join(tmpdir(), "desktop-sts-test-"));
	const outputPath = join(directory, "output");
	const fakeFetch = `
		import assert from 'node:assert/strict';
		let requests = 0;
		globalThis.fetch = async (url, options) => {
			assert.equal(options.redirect, 'manual');
			assert.ok(options.signal instanceof AbortSignal);
			if (requests++ === 0) {
				assert.equal(url.href, 'https://oidc.example.invalid/request?api-version=2&audience=https%3A%2F%2Fsts.kiloapps.io');
				assert.equal(options.headers.Authorization, 'Bearer ${requestToken}');
				assert.equal(options.method, undefined);
				return Response.json(${JSON.stringify(oidc)});
			}
			assert.equal(requests, 2);
			assert.equal(url, 'https://sts.kiloapps.io/v1/bundle');
			assert.equal(options.method, 'POST');
			assert.equal(options.headers.Authorization, 'Bearer ${oidcToken}');
			assert.equal(options.headers['Content-Type'], 'application/json');
			assert.equal(options.body, '{}');
			return Response.json(${JSON.stringify(response)}, { status: ${status} });
		};
	`;
	try {
		const result = spawnSync(
			process.execPath,
			["--import", `data:text/javascript,${encodeURIComponent(fakeFetch)}`, script],
			{
				encoding: "utf8",
				timeout: 5000,
				env: {
					...process.env,
					ACTIONS_ID_TOKEN_REQUEST_TOKEN: requestToken,
					ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example.invalid/request?api-version=2",
					GITHUB_OUTPUT: outputPath,
					INPUT_WORKLOAD: workload,
					INPUT_SECRETS: "OSX_NOTARIZATION_KEY\nOSX_P12_PASSWORD",
				},
			},
		);
		if (result.error) throw result.error;
		return {
			...result,
			output: result.status === 0 ? readFileSync(outputPath, "utf8") : undefined,
			outputPath,
			directory,
		};
	} catch (error) {
		rmSync(directory, { force: true, recursive: true });
		throw error;
	}
}

test("exchanges the OIDC token and masks and outputs only the requested values", (t) => {
	const result = runExchange();
	t.after(() => rmSync(result.directory, { force: true, recursive: true }));
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stderr, "");
	assert.equal(result.stdout.includes(requestToken), false);
	assert.equal(result.stdout.includes(unused), false);
	assert.match(result.stdout, /^::add-mask::fixture\.header\.signature$/m);
	assert.match(
		result.stdout,
		/^::add-mask::-----BEGIN FIXTURE KEY-----%0Aline%250Awith%25characters%0D%0A-----END FIXTURE KEY-----%0A$/m,
	);
	assert.match(result.stdout, /^::add-mask::line%250Awith%25characters$/m);
	assert.match(result.stdout, /^::add-mask::synthetic-password$/m);

	const [keyHeader, passwordHeader] = result.output.match(/^OSX_[A-Z0-9_]+<<sts_[\da-f-]+$/gm);
	const keyDelimiter = keyHeader.split("<<")[1];
	const passwordDelimiter = passwordHeader.split("<<")[1];
	assert.equal(
		result.output,
		[
			keyHeader,
			notarizationKey,
			keyDelimiter,
			passwordHeader,
			password,
			passwordDelimiter,
			"",
		].join(EOL),
	);
});

const failures = [
	["wrong workload", { response: { ...bundle, workload: "ci-other" } }, /expected .* bundle/],
	["stale bundle", { response: { ...bundle, stale: true } }, /fresh bundle/],
	[
		"wrong service environment",
		{ response: { ...bundle, environment: "staging" } },
		/expected .* bundle/,
	],
	[
		"missing key",
		{
			response: {
				...bundle,
				secrets: { OSX_NOTARIZATION_KEY: bundle.secrets.OSX_NOTARIZATION_KEY },
			},
		},
		/lacks usable values for: OSX_P12_PASSWORD/,
	],
	[
		"blank key",
		{
			response: {
				...bundle,
				secrets: { ...bundle.secrets, OSX_P12_PASSWORD: { value: " \t" } },
			},
		},
		/lacks usable values for: OSX_P12_PASSWORD/,
	],
	[
		"key explicitly reported missing",
		{ response: { ...bundle, missing: ["OSX_P12_PASSWORD"] } },
		/lacks usable values for: OSX_P12_PASSWORD/,
	],
	["STS denial", { status: 403 }, /STS returned HTTP 403/],
	["redirect", { status: 302 }, /STS returned HTTP 302/],
	["missing OIDC assertion", { oidc: {} }, /did not return a token/],
];
for (const [name, options, error] of failures) {
	test(`fails without publishing any outputs: ${name}`, (t) => {
		const result = runExchange(options);
		t.after(() => rmSync(result.directory, { force: true, recursive: true }));
		assert.equal(result.status, 1);
		assert.match(result.stderr, error);
		assert.throws(() => readFileSync(result.outputPath), { code: "ENOENT" });
		assert.equal(result.stdout.includes(password), false);
		assert.equal(result.stderr.includes(password), false);
	});
}
