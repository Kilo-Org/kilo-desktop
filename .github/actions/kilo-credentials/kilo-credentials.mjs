import { randomUUID } from "node:crypto";
import { appendFileSync, writeSync } from "node:fs";
import { EOL } from "node:os";

const stsOrigin = "https://sts.kiloapps.io";
const maxResponseBytes = 1024 * 1024;

function fail(message) {
	console.error(`::error title=Kilo credentials::${message}`);
	process.exit(1);
}

function mask(value) {
	// Workflow commands decode percent, CR and LF; mask both the entire value
	// and its individual nonblank lines (e.g. a multiline notarization key).
	for (const text of new Set([value, ...value.split(/[\r\n]+/)])) {
		if (text.trim()) {
			const escaped = text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
			writeSync(1, `::add-mask::${escaped}\n`);
		}
	}
}

async function requestJson(label, url, options) {
	const response = await fetch(url, {
		...options,
		redirect: "manual",
		signal: AbortSignal.timeout(30_000),
	}).catch(() => fail(`${label} request failed.`));
	if (response.status !== 200) fail(`${label} returned HTTP ${response.status}.`);
	if (!response.body) fail(`${label} returned no response body.`);

	try {
		let size = 0;
		const chunks = [];
		for await (const chunk of response.body) {
			size += chunk.byteLength;
			if (size > maxResponseBytes) fail(`${label} response is too large.`);
			chunks.push(chunk);
		}
		return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
	} catch {
		fail(`${label} returned an unreadable JSON response.`);
	}
}

async function main() {
	const workload = process.env.INPUT_WORKLOAD ?? "";
	const names = (process.env.INPUT_SECRETS ?? "").split(/\s+/).filter(Boolean);
	if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(workload)) fail("Expected an STS workload name.");
	if (
		!names.length ||
		new Set(names).size !== names.length ||
		names.some((name) => !/^[A-Z][A-Z0-9_]{0,127}$/.test(name))
	) {
		fail("Expected a list of distinct STS secret names.");
	}
	if (!process.env.GITHUB_OUTPUT) fail("This action requires GITHUB_OUTPUT.");

	const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
	const requestUrl = URL.parse(process.env.ACTIONS_ID_TOKEN_REQUEST_URL ?? "");
	if (!requestToken || requestUrl?.protocol !== "https:") {
		fail("GitHub OIDC is unavailable; the job needs id-token: write.");
	}
	requestUrl.searchParams.set("audience", stsOrigin);
	const oidc = await requestJson("GitHub OIDC", requestUrl, {
		headers: { Authorization: `Bearer ${requestToken}` },
	});
	const token = oidc?.value;
	if (typeof token !== "string" || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) {
		fail("GitHub OIDC did not return a token.");
	}
	mask(token);

	const bundle = await requestJson("STS", `${stsOrigin}/v1/bundle`, {
		method: "POST",
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
		body: "{}",
	});
	if (
		bundle?.status !== "ok" ||
		bundle.workload !== workload ||
		bundle.environment !== "production"
	) {
		fail(`STS did not return the expected ${workload} bundle.`);
	}
	if (bundle.stale !== false) fail("STS did not return a fresh bundle.");
	if (
		!Array.isArray(bundle.missing) ||
		!bundle.secrets ||
		typeof bundle.secrets !== "object" ||
		Array.isArray(bundle.secrets)
	) {
		fail("STS returned an invalid bundle.");
	}

	const values = new Map();
	const missing = [];
	for (const name of names) {
		const value = Object.hasOwn(bundle.secrets, name) ? bundle.secrets[name]?.value : undefined;
		if (
			typeof value !== "string" ||
			!value.trim() ||
			value.includes("\0") ||
			bundle.missing.includes(name)
		) {
			missing.push(name);
		} else {
			values.set(name, value);
		}
	}
	if (missing.length) fail(`STS bundle lacks usable values for: ${missing.join(", ")}.`);

	let output = "";
	for (const [name, value] of values) {
		mask(value);
		let delimiter;
		do {
			delimiter = `sts_${randomUUID()}`;
		} while (value.includes(delimiter));
		output += `${name}<<${delimiter}${EOL}${value}${EOL}${delimiter}${EOL}`;
	}
	appendFileSync(process.env.GITHUB_OUTPUT, output);
}

// Never print uncaught errors: they can contain URLs, response bodies or credentials.
await main().catch(() => fail("Could not read the STS bundle or write its outputs."));
