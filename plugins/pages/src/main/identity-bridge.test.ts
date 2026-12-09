import { afterEach, describe, expect, it } from "vitest";

import {
	createAgentToken,
	startIdentityBridge,
	verifyAgentToken,
	type IdentityBridge,
} from "./identity-bridge.js";

const bridges: IdentityBridge[] = [];

afterEach(async () => {
	await Promise.all(bridges.splice(0).map((bridge) => bridge.close()));
});

async function start(now = () => Date.now()) {
	const bridge = await startIdentityBridge({
		audience: "pages-desktop",
		signingKey: "signing-key-for-tests",
		pagesOrigin: () => "http://localhost:4321",
		user: { id: "local-user", name: "Ada" },
		now,
	});
	bridges.push(bridge);
	return bridge;
}

describe("agent tokens", () => {
	it("verifies tokens signed with the same key for the same audience before expiry", () => {
		const token = createAgentToken({
			audience: "pages-desktop",
			signingKey: "key-a",
			userId: "local-user",
			issuedAt: 1_000,
			lifetimeSeconds: 60,
		});

		expect(
			verifyAgentToken(token, {
				audience: "pages-desktop",
				signingKey: "key-a",
				nowSeconds: 1_030,
			}),
		).toBe(true);
		expect(
			verifyAgentToken(token, {
				audience: "pages-desktop",
				signingKey: "key-b",
				nowSeconds: 1_030,
			}),
		).toBe(false);
		expect(
			verifyAgentToken(token, {
				audience: "other",
				signingKey: "key-a",
				nowSeconds: 1_030,
			}),
		).toBe(false);
		expect(
			verifyAgentToken(token, {
				audience: "pages-desktop",
				signingKey: "key-a",
				nowSeconds: 1_060,
			}),
		).toBe(false);
		expect(
			verifyAgentToken("not-a-jwt", {
				audience: "pages-desktop",
				signingKey: "key-a",
				nowSeconds: 1_030,
			}),
		).toBe(false);
	});
});

describe("identity bridge", () => {
	it("approves browser sign-in with a single-use code bound to state", async () => {
		const bridge = await start();

		const redirect = await fetch(
			`${bridge.url}/pages-auth?audience=pages-desktop&state=state-123`,
			{ redirect: "manual" },
		);
		expect(redirect.status).toBe(302);
		const callback = new URL(redirect.headers.get("location")!);
		expect(callback.origin).toBe("http://localhost:4321");
		expect(callback.pathname).toBe("/api/auth/kilo/callback");
		expect(callback.searchParams.get("state")).toBe("state-123");
		const code = callback.searchParams.get("code")!;
		expect(code.length).toBeGreaterThan(10);

		const exchange = await fetch(`${bridge.url}/api/pages-auth/exchange`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${bridge.exchangeSecret}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ code, audience: "pages-desktop", state: "state-123" }),
		});
		expect(exchange.status).toBe(200);
		expect(await exchange.json()).toEqual({
			user: { id: "local-user", name: "Ada" },
			organizations: [],
		});

		const replay = await fetch(`${bridge.url}/api/pages-auth/exchange`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${bridge.exchangeSecret}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ code, audience: "pages-desktop", state: "state-123" }),
		});
		expect(replay.status).toBe(400);
	});

	it("rejects mismatched state, expired codes, wrong audience or wrong secret", async () => {
		let currentMs = 10_000;
		const bridge = await start(() => currentMs);

		const badSignIn = await fetch(`${bridge.url}/pages-auth?audience=wrong&state=s`, {
			redirect: "manual",
		});
		expect(badSignIn.status).toBe(400);

		const redirect = await fetch(`${bridge.url}/pages-auth?audience=pages-desktop&state=s1`, {
			redirect: "manual",
		});
		const code = new URL(redirect.headers.get("location")!).searchParams.get("code")!;

		const wrongSecret = await fetch(`${bridge.url}/api/pages-auth/exchange`, {
			method: "POST",
			headers: { authorization: "Bearer wrong", "content-type": "application/json" },
			body: JSON.stringify({ code, audience: "pages-desktop", state: "s1" }),
		});
		expect(wrongSecret.status).toBe(401);

		const wrongAudience = await fetch(`${bridge.url}/api/pages-auth/exchange`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${bridge.exchangeSecret}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ code, audience: "other", state: "s1" }),
		});
		expect(wrongAudience.status).toBe(401);

		const wrongState = await fetch(`${bridge.url}/api/pages-auth/exchange`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${bridge.exchangeSecret}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ code, audience: "pages-desktop", state: "different" }),
		});
		expect(wrongState.status).toBe(400);

		const expiring = await fetch(`${bridge.url}/pages-auth?audience=pages-desktop&state=s2`, {
			redirect: "manual",
		});
		const expiredCode = new URL(expiring.headers.get("location")!).searchParams.get("code")!;
		currentMs += 5 * 60_000;
		const expired = await fetch(`${bridge.url}/api/pages-auth/exchange`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${bridge.exchangeSecret}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ code: expiredCode, audience: "pages-desktop", state: "s2" }),
		});
		expect(expired.status).toBe(400);
	});

	it("exchanges a signed agent token for the same local user and answers 404 elsewhere", async () => {
		const bridge = await start();
		const token = createAgentToken({
			audience: "pages-desktop",
			signingKey: "signing-key-for-tests",
			userId: "local-user",
		});

		const ok = await fetch(`${bridge.url}/api/pages-auth/exchange`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${bridge.exchangeSecret}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ token, audience: "pages-desktop" }),
		});
		expect(ok.status).toBe(200);
		expect(await ok.json()).toEqual({
			user: { id: "local-user", name: "Ada" },
			organizations: [],
		});

		const unknown = await fetch(`${bridge.url}/unknown`);
		expect(unknown.status).toBe(404);
	});
});
