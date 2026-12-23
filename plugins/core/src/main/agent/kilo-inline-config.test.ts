import path from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { evaluateShell } from "../work-style/test-shell-permission.js";
import { kiloInlineConfigContent } from "./kilo-inline-config.js";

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
});
