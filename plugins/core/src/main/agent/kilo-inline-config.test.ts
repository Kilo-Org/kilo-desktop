import path from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { evaluateShell, matchShellPattern } from "../work-style/shell-permission.js";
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
		type Bash = string | Record<string, string>;
		const asMap = (bash: Bash): Record<string, string> =>
			typeof bash === "string" ? { "*": bash } : bash;
		// The ordered rule list Kilo evaluates: the person's bash rules, then our
		// bash* rules. Duplicated patterns stay as separate entries; the last match wins.
		const effective = (userBash: Bash[], command: string, ignoreCase = false): string => {
			const entries: [string, string][] = [];
			for (const layer of userBash) entries.push(...Object.entries(asMap(layer)));
			entries.push(...Object.entries(guardPermission(userBash)["bash*"] ?? {}));
			const match = entries.findLast(([pattern]) =>
				matchShellPattern(command, pattern, ignoreCase),
			);
			return match ? match[1] : "ask";
		};
		const bashStar = (userBash?: Bash[]) => guardPermission(userBash)["bash*"] ?? {};

		it("guards every command and adds no allow when nothing is denied", () => {
			const rules = bashStar();
			expect(Object.keys(rules)).toEqual([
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
			expect(new Set(Object.values(rules))).toEqual(new Set(["ask"]));
		});

		it("never emits an allow, whatever the person's bash rules", () => {
			const rules = bashStar([{ "cp *": "deny", "mv *": "allow", "tar *": "ask" }]);
			expect(Object.values(rules).every((action) => action !== "allow")).toBe(true);
		});

		it("raises a guarded command to ask over a person's allow", () => {
			expect(effective([{ "*": "allow" }], "cp .env leaked.txt")).toBe("ask");
			expect(effective([{ "*": "allow" }], "cp README.md copy.txt")).toBe("allow");
		});

		it("keeps a scalar bash deny denying every command", () => {
			expect(effective(["deny"], "cp .env leaked.txt")).toBe("deny");
			expect(effective(["deny"], "ls -la")).toBe("deny");
		});

		it("keeps a person's deny that only partly overlaps a guard (no under-detection)", () => {
			// `cp .env*` doesn't match the old sample `cp a.env b`, but must still win.
			const userBash = [{ "cp .env*": "deny" }];
			expect(effective(userBash, "cp .env leaked.txt")).toBe("deny");
			// A different .env copy the person didn't deny is still raised to ask.
			expect(effective(userBash, "cp config/app.env /tmp/x")).toBe("ask");
		});

		it("still guards the wider command when a person denies a narrower one (no over-detection)", () => {
			const userBash = [{ "tar -xf *": "deny" }];
			expect(effective(userBash, "tar -xf x.tar")).toBe("deny");
			expect(effective(userBash, "tar -xzf payload.tar -C /home/me/.config/kilo")).toBe("ask");
		});

		it.each([["cp *"], ["cp *.env*"]])("keeps a `%s: deny` denying a .env copy", (pattern) => {
			expect(effective([{ [pattern]: "deny" }], "cp .env leaked.txt")).toBe("deny");
		});

		it("lets a later layer's allow override an earlier layer's deny", () => {
			expect(effective([{ "cp *": "deny" }, { "cp *": "allow" }], "cp .env leaked.txt")).toBe(
				"ask",
			);
		});

		it("keeps a deny denying even when its pattern is also a guard pattern", () => {
			// `type foo.env:bar` matches both `type *.env*` and the later `type *env:*`.
			const userBash = [{ "type *.env*": "deny" }];
			expect(effective(userBash, "type foo.env:bar")).toBe("deny");
			const rules = bashStar(userBash);
			// The re-stated deny must come after every guard, not keep the guard's slot.
			expect(Object.keys(rules).indexOf("type *.env*")).toBeGreaterThan(
				Object.keys(rules).indexOf("type *env:*"),
			);
		});

		it("keeps a deny whatever the case, as win32 matches", () => {
			expect(effective([{ "CP *": "deny" }], "cp .env leaked.txt", true)).toBe("deny");
		});
	});
});
