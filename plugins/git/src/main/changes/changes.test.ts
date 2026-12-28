import { afterEach, describe, expect, it } from "vitest";

import { definePlugin } from "@kilo-desktop/kernel";

import { Changes, CHANGES_PANE_KIND } from "../../contracts";
import { bootGitMain, stopGitMains, workSession } from "../test-boot";
import { activateChanges } from ".";

afterEach(stopGitMains);

async function boot() {
	const host = await bootGitMain({
		entry: definePlugin({ register: (sdk) => activateChanges(sdk) }),
		workSessions: {
			workSessions: [workSession("s1"), workSession("loose", { workspaceId: null })],
		},
	});
	return {
		changes: host.kernel.kernelSdk.domainObjects.get(Changes)!,
		workSessions: host.workSessions!,
	};
}

describe("kilo.git/changes", () => {
	it("shows a session's Changes pane, on a changed file when asked", async () => {
		const { changes, workSessions } = await boot();

		await expect(changes.methods.open({ workSessionId: "s1" })).resolves.toEqual({
			paneId: "pane_1",
		});
		expect(workSessions.opened).toEqual([{ workSessionId: "s1", kind: CHANGES_PANE_KIND }]);

		await expect(changes.methods.open({ workSessionId: "s1", path: "src/a.ts" })).resolves.toEqual({
			paneId: "pane_1",
			workspaceDirectory: "/app",
			relativePath: "src/a.ts",
		});
		expect(workSessions.opened.at(-1)?.metadata).toMatchObject({
			workspaceDirectory: "/app",
			revealPath: "src/a.ts",
		});
	});

	it("refuses paths outside the session's folders, and sessions without any", async () => {
		const { changes, workSessions } = await boot();

		await expect(
			changes.methods.open({ workSessionId: "s1", path: "/etc/hosts" }),
		).rejects.toMatchObject({ code: "VALIDATION" });
		await expect(changes.methods.open({ workSessionId: "loose" })).rejects.toThrow(
			"no workspace folders",
		);
		expect(workSessions.opened).toEqual([]);
	});
});
