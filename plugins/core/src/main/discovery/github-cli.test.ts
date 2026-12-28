import { beforeEach, expect, it, vi } from "vitest";

const { execa } = vi.hoisted(() => ({ execa: vi.fn() }));
vi.mock("execa", () => ({ execa }));

import { createGithubQuery } from "./github-cli";

const signal = new AbortController().signal;
const query = createGithubQuery(async () => {});

beforeEach(() => {
	execa.mockReset();
});

it("passes values as JSON on stdin to github.com, never as arguments the CLI could expand", async () => {
	execa.mockResolvedValue({ exitCode: 0, stderr: "", stdout: '{"data":{"ok":true}}' });
	const variables = { owner: "@/etc/passwd", number: 1 };
	await expect(query("query { ok }", variables, signal)).resolves.toEqual({
		data: { ok: true },
		errors: [],
	});
	const [command, args, options] = execa.mock.calls[0]!;
	expect(command).toBe("gh");
	expect(args).toEqual(["api", "graphql", "--hostname", "github.com", "--input", "-"]);
	expect(JSON.parse(options.input)).toEqual({ query: "query { ok }", variables });
	expect(options.env).toMatchObject({ GH_PROMPT_DISABLED: "1" });
});

it("waits for the login shell's PATH before looking for the CLI", async () => {
	let ready!: () => void;
	const environment = new Promise<void>((resolve) => (ready = resolve));
	execa.mockResolvedValue({ exitCode: 0, stderr: "", stdout: '{"data":{}}' });
	const pending = createGithubQuery(() => environment)("query { ok }", {}, signal);
	await Promise.resolve();
	expect(execa).not.toHaveBeenCalled();
	ready();
	await pending;
	expect(execa).toHaveBeenCalledOnce();
});

it("keeps a partial answer, which the CLI reports as a failure", async () => {
	const errors = [{ type: "FORBIDDEN", message: "Resource protected by SAML" }];
	execa.mockResolvedValue({
		exitCode: 1,
		stderr: "gh: Resource protected by SAML",
		stdout: JSON.stringify({ data: { list: null }, errors }),
	});
	await expect(query("query { list }", {}, signal)).resolves.toEqual({
		data: { list: null },
		errors,
	});
});

it.each([
	["missing", { code: "ENOENT", stderr: "", stdout: "" }],
	["signed-out", { exitCode: 4, stderr: "run: gh auth login", stdout: "" }],
	["signed-out", { exitCode: 1, stderr: "gh: Bad credentials (HTTP 401)", stdout: "{}" }],
	["failed", { exitCode: 1, stderr: "error connecting to acme-private", stdout: "" }],
	["failed", { timedOut: true, stderr: "", stdout: '{"data":' }],
])("reports %s without repeating the CLI's output", async (reason, result) => {
	execa.mockResolvedValue(result);
	await expect(query("query { ok }", {}, signal)).rejects.toMatchObject({
		reason,
		message: `GitHub CLI: ${reason}`,
	});
});
