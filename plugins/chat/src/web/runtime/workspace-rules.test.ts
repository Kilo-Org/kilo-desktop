import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeKiloServer } from "../../test/fake-kilo-server";
import { readFolderRules } from "./workspace-rules";

let server: FakeKiloServer;

beforeEach(() => {
	server = new FakeKiloServer();
	server.install();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("readFolderRules", () => {
	it("returns the folder's instruction files", async () => {
		server.rules["/projects/app"] = [
			{ name: "AGENTS.md", path: "/projects/app/AGENTS.md", content: "Use tabs." },
		];

		await expect(readFolderRules(server.connection, "/projects/app")).resolves.toMatchObject({
			directory: "/projects/app",
			target: "/projects/app/AGENTS.md",
			files: [{ path: "/projects/app/AGENTS.md", exists: true, content: "Use tabs." }],
		});
	});

	it("answers undefined when the server has no config.rules route", async () => {
		server.rulesUnavailable = true;

		await expect(readFolderRules(server.connection, "/projects/app")).resolves.toBeUndefined();
	});

	it("throws on a real failure so callers can tell it from an older build", async () => {
		server.rulesFailureStatus = 500;

		await expect(readFolderRules(server.connection, "/projects/app")).rejects.toThrow(
			/\/projects\/app/,
		);
	});
});
