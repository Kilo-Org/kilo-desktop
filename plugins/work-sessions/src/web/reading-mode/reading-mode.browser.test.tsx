import { useEffect, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { definePlugin, type PluginSdk } from "@kilo-desktop/kernel";
import { testManifest } from "@kilo-desktop/kernel/testing";

import {
	grantDataCollection,
	paneKindPlugin,
	pane,
	panesOf,
	renderWorkSessions,
	telemetrySink,
	workSession,
} from "../../testing";
import { ReadingMode, SavedItems, WorkSessionsView, type PaneProps } from "../../contracts";

const WAIT = { timeout: 5_000 };
const none = () => () => {};

/** A pane of a plugin that knows nothing about chats or files, with text to read. */
function DocPane({ pane: shown, reading }: PaneProps) {
	const view = useSyncExternalStore(reading?.subscribe ?? none, reading?.view ?? (() => null));
	const text = shown.metadata.text ?? "";
	useEffect(
		() =>
			reading?.offer({
				available: () => text !== "",
				targetNearMiddle: () => ({ kind: "doc", block: 0 }),
				reveal: () => revealed(shown.id),
				entryContext: () => ({ blockCount: 1, streaming: false }),
			}),
		[reading, shown.id, text],
	);
	return (
		<div>
			<p>Pane {shown.id}</p>
			{view?.container ? createPortal(<p>{text}</p>, view.container) : null}
		</div>
	);
}
const revealed = vi.fn<(paneId: string) => void>();

const board = {
	manifest: testManifest("test.board", {
		contributes: {
			extensions: { "kilo.work-sessions/work-sessions-view": [{ id: "board", title: "Board" }] },
		},
	}),
	web: definePlugin({
		register(sdk: PluginSdk) {
			sdk.extensions.implement(WorkSessionsView, "board", { component: () => <p>Board body</p> });
		},
	}),
};

async function show(text = "Something worth reading") {
	revealed.mockClear();
	const telemetry = telemetrySink();
	const doc = pane("p1", "test.docs/doc", { metadata: { text } });
	const app = await renderWorkSessions({
		workSessions: [workSession("a"), workSession("b")],
		panes: { a: panesOf([doc], { activePaneId: "p1" }) },
		guests: [
			paneKindPlugin("test.docs", [{ id: "doc", component: DocPane }]),
			board,
			telemetry.plugin,
		],
		beforeRender: grantDataCollection,
		open: "a",
	});
	await expect.element(page.getByText("Pane p1"), WAIT).toBeVisible();
	const mode = app.host.renderer.kernelSdk.domainObjects.get(ReadingMode)!;
	const events: unknown[] = [];
	mode.on("entered", ({ paneId, surface }) => events.push(["entered", paneId, surface]));
	mode.on("exited", ({ paneId, reason }) => events.push(["exited", paneId, reason]));
	return { ...app, mode, events, telemetry };
}

const content = () => page.getByTestId("reading-mode-content");

async function read(app: Awaited<ReturnType<typeof show>>) {
	await expect.poll(() => app.mode.getState().available, WAIT).toBe(true);
	await app.run("toggle-reading-mode");
	await expect.element(content(), WAIT).toHaveTextContent("Something worth reading");
}

describe("kilo.work-sessions/reading-mode", () => {
	it("reads any pane kind that offers its content, and says so", async () => {
		const app = await show();

		await read(app);
		expect(app.mode.getState().reading).toMatchObject({
			workSessionId: "a",
			paneId: "p1",
			surface: "doc",
		});

		await userEvent.keyboard("{Escape}");
		await expect.element(content()).not.toBeInTheDocument();
		await expect
			.poll(() => app.events, WAIT)
			.toEqual([
				["entered", "p1", "doc"],
				["exited", "p1", "escape"],
			]);
		expect(app.mode.getState().reading).toBeNull();
		await expect.poll(() => revealed.mock.calls, WAIT).toEqual([["p1"]]);
	});

	it("leaves with the shortcut that entered it", async () => {
		const app = await show();
		await read(app);

		await app.run("toggle-reading-mode");

		await expect.poll(() => app.events.at(-1), WAIT).toEqual(["exited", "p1", "shortcut"]);
	});

	it.each([
		["another work session opens", { workSessionId: "b" }],
		["a view covers the work session", { view: "test.board/board" }],
	])("ends when %s", async (_, to) => {
		const app = await show();
		await read(app);

		if ("workSessionId" in to) await app.window().methods.openWorkSession(to);
		else await app.window().methods.showView(to);

		await expect.poll(() => app.events.at(-1), WAIT).toEqual(["exited", "p1", "session-switched"]);
		await expect.element(content()).not.toBeInTheDocument();
	});

	it("lets another plugin enter and leave it", async () => {
		const app = await show();
		await expect.poll(() => app.mode.getState().available, WAIT).toBe(true);

		await expect(app.mode.methods.enter(undefined)).resolves.toEqual({ entered: true });
		await expect.element(content(), WAIT).toHaveTextContent("Something worth reading");
		await app.mode.methods.exit(undefined);

		await expect.poll(() => app.events.at(-1), WAIT).toEqual(["exited", "p1", "other"]);
	});

	it("is entered once, however many ask while it opens or is open", async () => {
		const app = await show();
		await expect.poll(() => app.mode.getState().available, WAIT).toBe(true);

		await Promise.all([app.run("toggle-reading-mode"), app.mode.methods.enter(undefined)]);
		await expect.element(content(), WAIT).toHaveTextContent("Something worth reading");
		const { reading } = app.mode.getState();
		await expect(app.mode.methods.enter(undefined)).resolves.toEqual({ entered: true });

		expect(app.mode.getState().reading).toEqual(reading);
		await app.mode.methods.exit(undefined);
		await expect.poll(() => app.telemetry.events("focus-exited"), WAIT).toHaveLength(1);
		expect(app.telemetry.events("focus-entered")).toHaveLength(1);
		expect(app.events).toEqual([
			["entered", "p1", "doc"],
			["exited", "p1", "other"],
		]);
	});

	it("counts what is saved while reading once, not again when a removal is undone", async () => {
		const app = await show();
		await read(app);
		const saved = app.host.renderer.kernelSdk.domainObjects.get(SavedItems)!;
		const { item } = await saved.methods.add({
			workSessionId: "a",
			source: "test.docs/text",
			ref: { type: "test.docs/doc", id: "p1" },
			title: "Doc",
			text: "worth",
			anchor: "{}",
		});
		await saved.methods.remove({ id: item.id });
		await saved.methods.restore({ item });

		await userEvent.keyboard("{Escape}");

		await expect
			.poll(() => app.telemetry.events("focus-exited"), WAIT)
			.toEqual([expect.objectContaining({ savesCreated: "1" })]);
	});

	it("isn't available for a pane with nothing to read", async () => {
		const app = await show("");

		await expect(app.mode.methods.enter(undefined)).resolves.toEqual({ entered: false });

		expect(app.mode.getState()).toEqual({ reading: null, available: false });
		await expect
			.poll(() => app.telemetry.events("focus-entry-failed"), WAIT)
			.toEqual([{ reason: "no-content" }]);
	});
});
