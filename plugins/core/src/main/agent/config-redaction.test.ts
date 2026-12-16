import { describe, expect, it } from "vitest";

import { REDACTED, redactConfigObject, redactConfigValue } from "./config-redaction";

describe("config-redaction", () => {
	it("redacts API keys, tokens, passwords, and secrets across nested objects", () => {
		const fakeOpenAiKey = ["sk", "proj", "FAKE".repeat(4)].join("-");
		const input = {
			provider: {
				openai: {
					options: {
						apiKey: fakeOpenAiKey,
						baseURL: "https://api.openai.com/v1",
					},
				},
				custom: {
					api_key: "plain-secret-key",
					clientSecret: "my-client-secret",
					password: "hunter2",
					refresh_token: "rt_12345",
				},
			},
		};

		expect(redactConfigObject(input)).toEqual({
			provider: {
				openai: {
					options: {
						apiKey: REDACTED,
						baseURL: "https://api.openai.com/v1",
					},
				},
				custom: {
					api_key: REDACTED,
					clientSecret: REDACTED,
					password: REDACTED,
					refresh_token: REDACTED,
				},
			},
		});
	});

	it("redacts Authorization, Cookie, and API key headers while preserving safe headers", () => {
		const input = {
			mcp: {
				remote: {
					type: "remote",
					url: "https://mcp.example.com",
					headers: {
						Authorization: "Bearer super-secret-jwt-token",
						"Proxy-Authorization": "Basic dXNlcjpwYXNz",
						Cookie: "session=abc123",
						"X-API-Key": "secret-header-value",
						"Content-Type": "application/json",
					},
				},
			},
		};

		expect(redactConfigObject(input)).toEqual({
			mcp: {
				remote: {
					type: "remote",
					url: "https://mcp.example.com",
					headers: {
						Authorization: REDACTED,
						"Proxy-Authorization": REDACTED,
						Cookie: REDACTED,
						"X-API-Key": REDACTED,
						"Content-Type": "application/json",
					},
				},
			},
		});
	});

	it("preserves pure {env:...} placeholder references so Desktop config stays inspectable", () => {
		const input = {
			mcp: {
				desktop: {
					type: "remote",
					url: "{env:KILO_DESKTOP_WEBMCP_URL}",
					headers: {
						Authorization: "Bearer {env:KILO_DESKTOP_WEBMCP_TOKEN}",
					},
				},
			},
			provider: {
				kilo: {
					options: {
						apiKey: "{env:KILO_API_KEY}",
					},
				},
			},
		};

		expect(redactConfigObject(input)).toEqual(input);
	});

	it("redacts secret environment variables in env and environment maps while keeping non-secret ones", () => {
		const fakeGhToken = ["ghp", "0".repeat(36)].join("_");
		const input = {
			mcp: {
				github: {
					type: "local",
					command: ["npx", "-y", "@modelcontextprotocol/server-github"],
					environment: {
						GITHUB_PERSONAL_ACCESS_TOKEN: fakeGhToken,
						OPENAI_API_KEY: "raw-key",
						DB_PASSWORD: "secret",
						NODE_ENV: "production",
						LOG_LEVEL: "info",
					},
				},
			},
		};

		expect(redactConfigObject(input)).toEqual({
			mcp: {
				github: {
					type: "local",
					command: ["npx", "-y", "@modelcontextprotocol/server-github"],
					environment: {
						GITHUB_PERSONAL_ACCESS_TOKEN: REDACTED,
						OPENAI_API_KEY: REDACTED,
						DB_PASSWORD: REDACTED,
						NODE_ENV: "production",
						LOG_LEVEL: "info",
					},
				},
			},
		});
	});

	it("redacts secret-looking values even under generic keys or in arrays", () => {
		const fakeJwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjMifQ", "signaturesig"].join(".");
		const fakeKey = ["sk", "1234567890abcdefghijklmnop"].join("-");
		const fakeUrl = ["https://alice", "fake-pass@proxy.internal:8080/api"].join(":");
		const input = {
			notes: `Bearer ${fakeJwt}`,
			args: ["--url", fakeUrl, fakeKey, "normal-arg"],
		};

		expect(redactConfigObject(input)).toEqual({
			notes: REDACTED,
			args: ["--url", "https://[REDACTED]@proxy.internal:8080/api", REDACTED, "normal-arg"],
		});
	});

	it("does not over-redact numeric token limits or normal permission rules", () => {
		const input = {
			maxTokens: 8192,
			tokenLimit: 128000,
			permission: {
				"bash*": {
					"tar *": "ask",
					"git status": "allow",
				},
				suggest: "deny",
			},
		};

		expect(redactConfigValue(input)).toEqual(input);
	});

	it("propagates secret-key taint into nested objects and primitives while keeping {env:...} placeholders", () => {
		const input = {
			provider: {
				gcp: {
					options: {
						credentials: {
							client_email: "svc@example.iam.gserviceaccount.com",
							key: "raw-nested-secret",
							pin: 4242,
							ref: "{env:GCP_CREDENTIAL}",
						},
						secret: {
							value: "another-raw-secret",
						},
					},
				},
			},
		};

		expect(redactConfigObject(input)).toEqual({
			provider: {
				gcp: {
					options: {
						credentials: {
							client_email: REDACTED,
							key: REDACTED,
							pin: REDACTED,
							ref: "{env:GCP_CREDENTIAL}",
						},
						secret: {
							value: REDACTED,
						},
					},
				},
			},
		});
	});

	it("redacts embedded secrets, token-only URLs, query params, webhooks, channel tokens, and PEM keys", () => {
		const fakeOpenAi = ["sk", "1234567890abcdefghijklmnop"].join("-");
		const fakeGh = ["ghp", "A".repeat(24)].join("_");
		const fakeGroq = ["gsk", "B".repeat(24)].join("_");
		const fakePem = [
			"-----BEGIN PRIVATE KEY-----",
			"MIIBVQIBADANBgkqhkiG9w0BAQEFAASCAT8wggE7AgEAAkEA",
			"-----END PRIVATE KEY-----",
		].join("\n");
		const input = {
			mcp: {
				cli: {
					command: [
						"tool",
						`--api-key=${fakeOpenAi}`,
						`--header=Authorization: bearer ${"x".repeat(20)}`,
						`https://${fakeGh}@github.com/org/repo.git`,
						"https://api.example.com/v1?api_key=raw-query-secret&v=2&ref={env:API_KEY}",
						"https://conda.anaconda.org/t/abcdefgh123456/main",
						"https://hooks.slack.com/services/T000/B000/XXXX",
						fakeGroq,
						fakePem,
					],
				},
			},
		};

		expect(redactConfigObject(input)).toEqual({
			mcp: {
				cli: {
					command: [
						"tool",
						`--api-key=${REDACTED}`,
						`--header=Authorization: bearer ${REDACTED}`,
						`https://${REDACTED}@github.com/org/repo.git`,
						`https://api.example.com/v1?api_key=${REDACTED}&v=2&ref={env:API_KEY}`,
						`https://conda.anaconda.org/t/${REDACTED}/main`,
						`https://hooks.slack.com/${REDACTED}`,
						REDACTED,
						REDACTED,
					],
				},
			},
		});
	});

	it("preserves permission actions and null delete sentinels under secret-named keys in permission blocks", () => {
		const input = {
			permission: {
				desktop_auth_get_token: "ask",
				desktop_credentials_export: null,
				read: {
					"*_private_key": "deny",
					"*secret*": "deny",
					"*.ts": "allow",
				},
			},
			agent: {
				code: {
					permission: {
						desktop_credentials_export: "deny",
						bash: {
							"*password*": "ask",
							"*_private_key": null,
						},
					},
				},
			},
		};

		expect(redactConfigObject(input)).toEqual(input);
	});

	it("still redacts non-action secret values nested under permission blocks", () => {
		const input = {
			permission: {
				custom: {
					password: "raw-password-value",
					apiKey: "plain-secret",
					legit: "ask",
				},
			},
			agent: {
				code: {
					permission: {
						extra: {
							client_secret: "shh-secret",
						},
					},
				},
			},
		};

		expect(redactConfigObject(input)).toEqual({
			permission: {
				custom: {
					password: REDACTED,
					apiKey: REDACTED,
					legit: "ask",
				},
			},
			agent: {
				code: {
					permission: {
						extra: {
							client_secret: REDACTED,
						},
					},
				},
			},
		});
	});

	it("scrubs sensitive URL fragment parameters, prefixed credential query params, and PGP private key blocks", () => {
		const fakePgp = [
			"-----BEGIN PGP PRIVATE KEY BLOCK-----",
			"Version: GnuPG v2",
			"",
			"lQOYBGPfakeKeyMaterial+/=",
			"=abcd",
			"-----END PGP PRIVATE KEY BLOCK-----",
		].join("\n");
		const input = {
			callback: "https://example.com/cb#access_token=frag-secret&state=ok",
			callbackWithQuestionInValue: "https://example.com/cb#access_token=abc?def&state=ok",
			callbackWithNextQuery: "https://example.com/cb#access_token=frag-secret&next=/app?tab=1",
			callbackWithNestedQuery: "https://example.com/cb#state=ok?access_token=secret",
			callbackWithPathEquals: "https://example.com/app#/cb/x=1?token=secret",
			callbackTrailingQ: "https://example.com/cb#access_token=frag-secret?",
			spaCallback: "https://example.com/app#/oauth?id_token=jwt-secret&tab=1",
			presigned:
				"https://s3.example.com/obj?X-Amz-Signature=sig123&X-Amz-Security-Token=sec456&session_token=sess789&authorization=auth000&region=us-east-1",
			pgp: `prefix ${fakePgp} suffix`,
		};

		expect(redactConfigObject(input)).toEqual({
			callback: `https://example.com/cb#access_token=${REDACTED}&state=ok`,
			callbackWithQuestionInValue: `https://example.com/cb#access_token=${REDACTED}&state=ok`,
			callbackWithNextQuery: `https://example.com/cb#access_token=${REDACTED}&next=/app?tab=1`,
			callbackWithNestedQuery: `https://example.com/cb#state=ok?access_token=${REDACTED}`,
			callbackWithPathEquals: `https://example.com/app#/cb/x=1?token=${REDACTED}`,
			callbackTrailingQ: `https://example.com/cb#access_token=${REDACTED}`,
			spaCallback: `https://example.com/app#/oauth?id_token=${REDACTED}&tab=1`,
			presigned: `https://s3.example.com/obj?X-Amz-Signature=${REDACTED}&X-Amz-Security-Token=${REDACTED}&session_token=${REDACTED}&authorization=${REDACTED}&region=us-east-1`,
			pgp: `prefix ${REDACTED} suffix`,
		});
	});

	it("handles deeply nested `?` fragments in linear time without stack overflow", () => {
		const manyQuestions = `https://example.com/#${"?".repeat(100_000)}token=secret`;
		expect(redactConfigObject({ url: manyQuestions }).url).toBe(
			`https://example.com/#${"?".repeat(100_000)}token=${REDACTED}`,
		);

		const chainedQueries = `https://example.com/#${"a=?".repeat(20_000)}token=secret`;
		expect(redactConfigObject({ url: chainedQueries }).url).toBe(
			`https://example.com/#${"a=?".repeat(20_000)}token=${REDACTED}`,
		);
	});
});
