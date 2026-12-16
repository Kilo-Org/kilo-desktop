import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeKiloServer } from "../../test/fake-kilo-server";
import { rulesQueryKey } from "./rules-query";
import { folderInstructionsOver } from "./system-prompt";

const FOLDERS = [
	{ path: "/projects/app", isPrimary: true },
	{ path: "/projects/lib", isPrimary: false },
];
const LIB_RULES = {
	directory: "/projects/lib",
	target: "/projects/lib/AGENTS.md",
	files: [
		{
			name: "AGENTS.md",
			path: "/projects/lib/AGENTS.md",
			exists: true,
			editable: true,
			content: "Be terse.",
		},
	],
};

let server: FakeKiloServer;
let queries: QueryClient;

beforeEach(() => {
	server = new FakeKiloServer();
	server.install();
	queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
	queries.clear();
	vi.unstubAllGlobals();
});

const connect = () => Promise.resolve(server.connection);

describe("folderInstructionsOver", () => {
	it("reads an additional folder's rules once, then from the shared cache", async () => {
		server.rules["/projects/lib"] = [
			{ name: "AGENTS.md", path: "/projects/lib/AGENTS.md", content: "Be terse." },
		];

		const first = await folderInstructionsOver(queries, connect, FOLDERS);
		const second = await folderInstructionsOver(queries, connect, FOLDERS);

		expect(first).toEqual(["Instructions from: /projects/lib/AGENTS.md\nBe terse."]);
		expect(second).toEqual(first);
		expect(server.requestsTo("GET", "/config/rules")).toHaveLength(1);
	});

	it("uses what the composer's popover already read", async () => {
		queries.setQueryData(rulesQueryKey(server.connection, "/projects/lib"), LIB_RULES);

		await expect(folderInstructionsOver(queries, connect, FOLDERS)).resolves.toEqual([
			"Instructions from: /projects/lib/AGENTS.md\nBe terse.",
		]);
		expect(server.requestsTo("GET", "/config/rules")).toHaveLength(0);
	});

	it("sends without a slow folder's rules, and keeps reading them for the next turn", async () => {
		server.rules["/projects/lib"] = LIB_RULES.files;
		let release!: () => void;
		server.rulesGate = new Promise((resolve) => {
			release = resolve;
		});

		await expect(
			folderInstructionsOver(queries, connect, FOLDERS, { timeoutMs: 10 }),
		).resolves.toEqual([]);

		release();
		await vi.waitFor(() =>
			expect(queries.getQueryData(rulesQueryKey(server.connection, "/projects/lib"))).toBeTruthy(),
		);
		await expect(
			folderInstructionsOver(queries, connect, FOLDERS, { timeoutMs: 10 }),
		).resolves.toHaveLength(1);
	});

	it("keeps sending cached rules while a slow refresh of stale ones runs", async () => {
		const key = rulesQueryKey(server.connection, "/projects/lib");
		queries.setQueryData(key, LIB_RULES, { updatedAt: Date.now() - 60_000 });
		server.rules["/projects/lib"] = [
			{ name: "AGENTS.md", path: "/projects/lib/AGENTS.md", content: "Be thorough." },
		];
		let release!: () => void;
		server.rulesGate = new Promise((resolve) => {
			release = resolve;
		});

		await expect(
			folderInstructionsOver(queries, connect, FOLDERS, { timeoutMs: 10 }),
		).resolves.toEqual(["Instructions from: /projects/lib/AGENTS.md\nBe terse."]);
		expect(server.requestsTo("GET", "/config/rules")).toHaveLength(1);

		release();
		await vi.waitFor(() =>
			expect(queries.getQueryData<{ files: { content: string }[] }>(key)?.files[0]?.content).toBe(
				"Be thorough.",
			),
		);
		await expect(folderInstructionsOver(queries, connect, FOLDERS)).resolves.toEqual([
			"Instructions from: /projects/lib/AGENTS.md\nBe thorough.",
		]);
	});

	it("doesn't read a folder that just failed again on every send", async () => {
		server.rulesFailingDirectories.add("/projects/lib");

		await expect(folderInstructionsOver(queries, connect, FOLDERS)).resolves.toEqual([]);
		await expect(folderInstructionsOver(queries, connect, FOLDERS)).resolves.toEqual([]);
		expect(server.requestsTo("GET", "/config/rules")).toHaveLength(1);

		server.rulesFailingDirectories.clear();
		server.rules["/projects/lib"] = LIB_RULES.files;
		await expect(
			folderInstructionsOver(queries, connect, FOLDERS, { staleMs: 0 }),
		).resolves.toHaveLength(1);
	});

	it("doesn't refresh stale cached rules that just failed to refresh on every send", async () => {
		const key = rulesQueryKey(server.connection, "/projects/lib");
		queries.setQueryData(key, LIB_RULES, { updatedAt: Date.now() - 60_000 });
		server.rulesFailingDirectories.add("/projects/lib");
		const cached = ["Instructions from: /projects/lib/AGENTS.md\nBe terse."];

		await expect(folderInstructionsOver(queries, connect, FOLDERS)).resolves.toEqual(cached);
		await vi.waitFor(() => expect(queries.getQueryState(key)?.status).toBe("error"));
		await expect(folderInstructionsOver(queries, connect, FOLDERS)).resolves.toEqual(cached);

		expect(server.requestsTo("GET", "/config/rules")).toHaveLength(1);
	});

	it("doesn't connect when the workspace has no additional folder", async () => {
		const connectSpy = vi.fn(connect);

		await expect(folderInstructionsOver(queries, connectSpy, [FOLDERS[0]!])).resolves.toEqual([]);
		expect(connectSpy).not.toHaveBeenCalled();
	});

	it("adds nothing while Kilo isn't connected", async () => {
		await expect(
			folderInstructionsOver(queries, () => Promise.reject(new Error("offline")), FOLDERS),
		).resolves.toEqual([]);
	});
});
