import path from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { evaluateShell } from "../work-style/test-shell-permission.js";
import { guardPermission, kiloInlineConfigContent } from "./kilo-inline-config.js";

const COMMANDS_ASK = {
	"bash*": {
		"tar *": "ask",
		"unzip *": "ask",
		"gzip *": "ask",
		"gunzip *": "ask",
		"cp *.env*": "ask",
		"mv *.env*": "ask",
		"type *.env*": "ask",
		"ls *env:*": "ask",
		"cat *env:*": "ask",
		"type *env:*": "ask",
	},
};

describe("Kilo inline config", () => {
	it("passes plugins to Kilo as file URLs alongside the pinned indexing base", () => {
		const file = path.join("/tmp", "kilo plugins", "anaconda-notebooks.js");

		expect(JSON.parse(kiloInlineConfigContent([file], "https://api.kilo.ai"))).toEqual({
			indexing: { kilo: { baseUrl: "https://api.kilo.ai" } },
			permission: COMMANDS_ASK,
			plugin: [pathToFileURL(file).href],
		});
	});

	it("pins the kilo indexing base even when there are no managed plugin files", () => {
		expect(JSON.parse(kiloInlineConfigContent([], "https://api.kilo.ai"))).toEqual({
			indexing: { kilo: { baseUrl: "https://api.kilo.ai" } },
			permission: COMMANDS_ASK,
		});
	});

	it("lists the user's global AGENTS.md as an instruction file", () => {
		const file = path.join("/home/me", ".config", "kilo", "AGENTS.md");

		expect(JSON.parse(kiloInlineConfigContent([], "https://api.kilo.ai", file))).toMatchObject({
			instructions: [file],
		});
		expect(JSON.parse(kiloInlineConfigContent([], "https://api.kilo.ai"))).not.toHaveProperty(
			"instructions",
		);
	});

	it("flows the base URL into the indexing pin unchanged", () => {
		expect(
			JSON.parse(kiloInlineConfigContent([], "http://127.0.0.1:4999")).indexing.kilo.baseUrl,
		).toBe("http://127.0.0.1:4999");
	});

	describe("shell commands that expose secrets", () => {
		const inlineRules = JSON.parse(kiloInlineConfigContent([], "https://api.kilo.ai")).permission[
			"bash*"
		] as Record<string, string>;
		// Kilo evaluates the inline rules after the user's own bash rules.
		const overUserAllow = { "*": "allow", ...inlineRules };

		it.each([
			"cp .env leaked.txt",
			"cp -f config/.env.local /tmp/x",
			'cp "./.env" leaked.txt',
			"cp README.md .env other/",
			"mv .env leaked.txt",
			"mv prod.env leaked.txt",
			"type .env",
			"type .\\.env.local",
			"ls env:",
			"ls env:\\",
			"cat env:API_KEY",
			"type env:API_KEY",
		])("asks before `%s`", (command) => {
			expect(evaluateShell(overUserAllow, command)).toBe("ask");
		});

		it.each(["TYPE .ENV", "ls Env:", "cat ENV:API_KEY"])(
			"asks before `%s` on Windows, whatever the case",
			(command) => {
				expect(evaluateShell(overUserAllow, command, { ignoreCase: true })).toBe("ask");
			},
		);

		it.each([
			"cp README.md copy.md",
			"mv src/env.ts src/environment.ts",
			"type node",
			"ls -la",
			"ls C:\\src",
			"cat src/env.ts",
		])("leaves `%s` to the user's rules", (command) => {
			expect(evaluateShell(overUserAllow, command)).toBe("allow");
		});

		it("never allows a command, which would override a user's deny", () => {
			expect(new Set(Object.values(inlineRules))).toEqual(new Set(["ask"]));
		});
	});

	describe("preserving a person's own bash denials", () => {
		const guards = (userBash?: (string | Record<string, string>)[]) =>
			guardPermission(userBash)["bash*"] ?? {};

		it("guards every command when nothing is denied", () => {
			expect(Object.keys(guards())).toEqual([
				"tar *",
				"unzip *",
				"gzip *",
				"gunzip *",
				"cp *.env*",
				"mv *.env*",
				"type *.env*",
				"ls *env:*",
				"cat *env:*",
				"type *env:*",
			]);
			expect(new Set(Object.values(guards()))).toEqual(new Set(["ask"]));
		});

		it("adds nothing when a scalar `bash: deny` already forbids every command", () => {
			expect(guardPermission(["deny"])).toEqual({});
		});

		it("keeps the guards when `bash` is allowed", () => {
			expect(Object.keys(guards(["allow"]))).toHaveLength(10);
		});

		it.each([
			["cp *", ["cp *.env*"]],
			["cp *.env*", ["cp *.env*"]],
			["mv *", ["mv *.env*"]],
			["tar *", ["tar *"]],
			["type *", ["type *.env*", "type *env:*"]],
			["ls *", ["ls *env:*"]],
		])("drops only the guards a `%s: deny` already covers", (pattern, dropped) => {
			const kept = guards([{ [pattern]: "deny" }]);
			for (const guard of dropped) expect(kept).not.toHaveProperty(guard);
			expect(Object.keys(kept)).toHaveLength(10 - dropped.length);
		});

		it("still guards a command the person later re-allowed over their own deny", () => {
			// Last match wins, so this person's effective `cp .env` is allow.
			expect(guards([{ "cp *": "deny", "cp *.env*": "allow" }])).toHaveProperty("cp *.env*", "ask");
		});

		it("keeps a guarded command the person only set to ask", () => {
			expect(guards([{ "cp *": "ask" }])).toHaveProperty("cp *.env*", "ask");
		});

		it("honors a denial from any of the config layers it reads", () => {
			const kept = guards([{ "mv *": "allow" }, { "cp *": "deny" }]);
			expect(kept).not.toHaveProperty("cp *.env*");
			expect(kept).toHaveProperty("mv *.env*", "ask");
		});

		it("drops the command whose scalar bash is denied even on Windows casing", () => {
			expect(guardPermission([{ "CP *": "deny" }])).not.toHaveProperty(["bash*", "cp *.env*"]);
		});
	});
});
