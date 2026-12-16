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
});
