import { describe, expect, it } from "vitest";

import { envGuards, windowsEnvGuards } from "./shell-env-files";
import { evaluateShell } from "./test-shell-permission";

const ALLOW = {
	"cat *": "allow",
	"grep *": "allow",
	"rg *": "allow",
	"tr *": "allow",
	"type *": "allow",
	"ls *": "allow",
	"printenv *": "allow",
} as const;

function table(guards: Record<string, string>): Record<string, string> {
	return { "*": "ask", ...ALLOW, ...guards };
}

describe("envGuards", () => {
	const rules = table(envGuards(ALLOW));

	it.each([
		"cat .env",
		"cat 'secrets/.env'",
		"cat a.txt .env.local",
		"grep KEY .env",
		"rg -n KEY sub/.env.prod -C2",
		"rg KEY config.env",
		"tr -d ',' < .env",
		"printenv",
		"printenv HOME",
	])("asks for %s", (command) => {
		expect(evaluateShell(rules, command)).toBe("ask");
	});

	it.each(["cat .env.example", "grep .env.example", "grep .env", "rg -n process.env src/"])(
		"allows %s",
		(command) => {
			expect(evaluateShell(rules, command)).toBe("allow");
		},
	);

	it("only derives rules for commands the map allows", () => {
		expect(envGuards({ "ls *": "allow" })).toEqual({});
		expect(envGuards({ "cat *": "allow" }, "deny")).toEqual({
			"cat *.env*": "deny",
			"cat .env.example": "allow",
		});
	});
});

describe("windowsEnvGuards", () => {
	const rules = table({ ...envGuards(ALLOW), ...windowsEnvGuards(ALLOW) });
	const win = { ignoreCase: true };

	it.each([
		"type .env",
		"TYPE .\\.env.local",
		"ls env:",
		"ls Env:\\",
		"ls -Path env:",
		"cat env:API_KEY",
		"type env:X",
	])("asks for %s", (command) => {
		expect(evaluateShell(rules, command, win)).toBe("ask");
	});

	it.each(["type .env.example", "type README.md", "ls C:\\src", "ls -la"])(
		"allows %s",
		(command) => {
			expect(evaluateShell(rules, command, win)).toBe("allow");
		},
	);

	it("only derives rules for commands the map allows", () => {
		expect(windowsEnvGuards({ "grep *": "allow" })).toEqual({});
		expect(windowsEnvGuards({ "ls *": "allow" }, "deny")).toEqual({ "ls *env:*": "deny" });
	});
});
