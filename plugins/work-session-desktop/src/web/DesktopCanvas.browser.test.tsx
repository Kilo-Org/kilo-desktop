import { cleanup, fireEvent } from "@testing-library/react";
import { TerminalIcon } from "lucide-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import {
	CHAT_LAYOUTS_FLAG,
	createLayout,
	movePaneToGroup,
	PANE_MIN_WIDTH,
	parseLayoutJson,
	serializeLayout,
	togglePin,
	type PaneProps,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import {
	pane as paneRecord,
	paneKindPlugin,
	panesOf,
	renderWorkSessions,
	workSession,
	workspace,
} from "@kilo-desktop/plugin-work-sessions/testing";

import manifest from "../../plugin.json";
import {
	DESKTOP_ARRANGEMENT_ID,
	DESKTOP_COMMANDS,
	DESKTOP_LAYOUT_FLAG,
	WORK_SESSION_DESKTOP_DEFINITIONS,
} from "../contracts";
import {
	DESKTOP_PINNED_Z_BASE,
	DESKTOP_WINDOW_MIN_HEIGHT,
	readDesktopFrames,
	writeDesktopFrames,
} from "./desktop-layout";
import { workSessionDesktopWebEntry } from "./index";

beforeEach(async () => {
	await page.viewport(1280, 800);
});

afterEach(() => {
	cleanup();
});

const SESSION = workSession("wses_desk", { title: "Desktop experiment", workspaceId: "w-app" });
const APP = workspace("w-app", "App", {
	folders: [{ id: "f", path: "/projects/app", isPrimary: true, position: 0 }],
});

const desktopPlugin = {
	manifest,
	definitions: WORK_SESSION_DESKTOP_DEFINITIONS,
	web: workSessionDesktopWebEntry,
};

const testPanesPlugin = paneKindPlugin("test.desktop", [
	{
		id: "agent",
		metadata: { title: "Agent", launch: { newSession: true, inSession: true } },
		component: ({ pane }: PaneProps) => <div data-qa-id={`pane-body-${pane.id}`}>{pane.id}</div>,
		icon: ({ className }) => <TerminalIcon className={className} />,
	},
	{
		id: "terminal",
		metadata: { title: "Terminal", launch: { newSession: true, inSession: true } },
		component: ({ pane }: PaneProps) => <div data-qa-id={`pane-body-${pane.id}`}>{pane.id}</div>,
		icon: ({ className }) => <TerminalIcon className={className} />,
	},
	{
		id: "frame",
		metadata: { title: "Embedded", launch: { newSession: true, inSession: true } },
		component: ({ pane }: PaneProps) => (
			<iframe title={pane.title} srcDoc="<p>shell</p>" className="h-full w-full" />
		),
		icon: ({ className }) => <TerminalIcon className={className} />,
	},
]);

function startTabDrag(source: HTMLElement) {
	vi.spyOn(source, "setPointerCapture").mockImplementation(() => undefined);
	vi.spyOn(source, "releasePointerCapture").mockImplementation(() => undefined);
	vi.spyOn(source, "hasPointerCapture").mockReturnValue(true);
	const rect = source.getBoundingClientRect();
	const startX = rect.left + rect.width / 2;
	const startY = rect.top + rect.height / 2;
	fireEvent.pointerDown(source, { button: 0, pointerId: 1, clientX: startX, clientY: startY });
	return {
		move(x: number, y: number) {
			fireEvent.pointerMove(source, { pointerId: 1, clientX: x, clientY: y });
		},
		dropAt(x: number, y: number) {
			fireEvent.pointerUp(source, { pointerId: 1, clientX: x, clientY: y });
		},
	};
}

describe("kilo.work-session-desktop plugin", () => {
	it("hides the Desktop header toggle when work-session-desktop flag is off", async () => {
		await renderWorkSessions({
			workSessions: [SESSION],
			workspaces: [APP],
			activeWorkspaceId: APP.id,
			open: SESSION.id,
			panes: {
				[SESSION.id]: panesOf([paneRecord("a", "test.desktop/agent", { title: "Agent" })], {
					activePaneId: "a",
				}),
			},
			guests: [desktopPlugin, testPanesPlugin],
		});

		const layoutMenu = page.getByTestId("chat-layouts-menu");
		await expect.element(layoutMenu).toBeVisible();
		await layoutMenu.click();
		await expect
			.element(page.getByTestId(`chat-pane-arrangement-${DESKTOP_ARRANGEMENT_ID}`))
			.not.toBeInTheDocument();
	});

	it("toggles Desktop mode via the Layout menu and command and preserves live pane DOM", async () => {
		const { calls, host } = await renderWorkSessions({
			flags: { [DESKTOP_LAYOUT_FLAG]: true },
			workSessions: [SESSION],
			workspaces: [APP],
			activeWorkspaceId: APP.id,
			open: SESSION.id,
			panes: {
				[SESSION.id]: panesOf(
					[
						paneRecord("a", "test.desktop/agent", { title: "Agent" }),
						paneRecord("b", "test.desktop/terminal", { title: "Terminal" }),
					],
					{ activePaneId: "a" },
				),
			},
			guests: [desktopPlugin, testPanesPlugin],
		});

		const layoutMenu = page.getByTestId("chat-layouts-menu");
		await expect.element(layoutMenu).toBeVisible();
		await expect.element(layoutMenu).toHaveAttribute("data-arrangement", "tiles");

		const agentNode = document.body.querySelector("[data-qa-id='pane-body-a']");
		const termNode = document.body.querySelector("[data-qa-id='pane-body-b']");
		expect(agentNode).not.toBeNull();
		expect(termNode).not.toBeNull();

		await layoutMenu.click();
		const desktopOption = page.getByTestId(`chat-pane-arrangement-${DESKTOP_ARRANGEMENT_ID}`);
		await expect.element(desktopOption).toBeVisible();
		await expect.element(desktopOption).toHaveAttribute("aria-pressed", "false");
		await desktopOption.click();
		await vi.waitFor(() =>
			expect(calls.setArrangement).toHaveBeenCalledWith(DESKTOP_ARRANGEMENT_ID),
		);
		await expect.element(page.getByTestId("chat-pane-desktop-surface")).toBeVisible();
		await expect.element(layoutMenu).toHaveAttribute("data-arrangement", DESKTOP_ARRANGEMENT_ID);
		expect(document.body.querySelector("[data-qa-id='pane-body-a']")).toBe(agentNode);
		expect(document.body.querySelector("[data-qa-id='pane-body-b']")).toBe(termNode);

		await host.renderer.commands.execute(`${manifest.id}/${DESKTOP_COMMANDS.toggle}`);
		await vi.waitFor(() => expect(calls.setArrangement).toHaveBeenCalledWith("tiles"));
		await expect.element(layoutMenu).toHaveAttribute("data-arrangement", "tiles");
		expect(document.body.querySelector("[data-qa-id='pane-body-a']")).toBe(agentNode);
	});

	it("switches between the dots, aurora and waves backgrounds and saves the choice", async () => {
		const { host } = await renderWorkSessions({
			flags: { [DESKTOP_LAYOUT_FLAG]: true },
			workSessions: [SESSION],
			workspaces: [APP],
			activeWorkspaceId: APP.id,
			open: SESSION.id,
			panes: {
				[SESSION.id]: panesOf([paneRecord("a", "test.desktop/agent", { title: "Agent" })], {
					activePaneId: "a",
					arrangement: DESKTOP_ARRANGEMENT_ID,
				}),
			},
			guests: [desktopPlugin, testPanesPlugin],
		});

		// Windows fill the desktop by default, so uncover its picker first.
		await page.getByTestId("chat-pane-minimize-group:a").click();
		const surface = page.getByTestId("chat-pane-desktop-surface");
		await expect.element(surface).toHaveAttribute("data-desktop-background", "dots");
		const painted = new Set([getComputedStyle(surface.element()).backgroundImage]);

		for (const background of ["aurora", "waves", "dots"]) {
			await page.getByRole("combobox", { name: "Desktop background" }).click();
			await page.getByTestId(`desktop-background-${background}`).click();
			await expect.element(surface).toHaveAttribute("data-desktop-background", background);
			expect(localStorage.getItem("kilo.work-session-desktop.background")).toBe(background);
			painted.add(getComputedStyle(surface.element()).backgroundImage);
		}
		expect(painted.size).toBe(3);

		// The palette commands work even when windows cover the picker.
		for (const background of ["aurora", "waves", "dots"]) {
			await host.renderer.commands.execute(`${manifest.id}/background-${background}`);
			await expect.element(surface).toHaveAttribute("data-desktop-background", background);
		}
	});

	it("draws waves in the workspace colour behind the windows without blocking the desktop", async () => {
		const { host } = await renderWorkSessions({
			flags: { [DESKTOP_LAYOUT_FLAG]: true },
			workSessions: [SESSION],
			workspaces: [APP],
			activeWorkspaceId: APP.id,
			open: SESSION.id,
			panes: {
				[SESSION.id]: panesOf([paneRecord("a", "test.desktop/agent", { title: "Agent" })], {
					activePaneId: "a",
					arrangement: DESKTOP_ARRANGEMENT_ID,
				}),
			},
			guests: [desktopPlugin, testPanesPlugin],
		});
		const waves = page.getByTestId("desktop-waves");
		await expect.element(page.getByTestId("chat-pane-desktop-surface")).toBeVisible();
		await expect.element(waves).not.toBeInTheDocument();

		await host.renderer.commands.execute(`${manifest.id}/background-waves`);
		await expect.element(waves).toBeVisible();
		// The test workspace's colour, #5EA0F7.
		expect(getComputedStyle(waves.element().querySelector("path")!).fill).toBe("rgb(94, 160, 247)");

		// Windows and the picker stay clickable over the waves.
		await page.getByTestId("chat-pane-minimize-group:a").click();
		await page.getByRole("combobox", { name: "Desktop background" }).click();
		await page.getByTestId("desktop-background-dots").click();
		await expect.element(waves).not.toBeInTheDocument();
	});

	it("tints the desktop with the open work session's workspace colour", async () => {
		const desktop = panesOf([paneRecord("a", "test.desktop/agent", { title: "Agent" })], {
			activePaneId: "a",
			arrangement: DESKTOP_ARRANGEMENT_ID,
		});
		const { host, window: win } = await renderWorkSessions({
			flags: { [DESKTOP_LAYOUT_FLAG]: true },
			workspaces: [
				workspace("w-red", "Red", { color: "#F87171" }),
				workspace("w-green", "Green", { color: "#34D399" }),
			],
			workSessions: [
				workSession("wses_red", { workspaceId: "w-red" }),
				workSession("wses_green", { workspaceId: "w-green" }),
				workSession("wses_loose", { workspaceId: null }),
			],
			activeWorkspaceId: "w-red",
			open: "wses_red",
			panes: { wses_red: desktop, wses_green: desktop, wses_loose: desktop },
			guests: [desktopPlugin, testPanesPlugin],
		});
		await host.renderer.commands.execute(`${manifest.id}/background-aurora`);
		const surfaces = () =>
			[...document.querySelectorAll("[data-qa-id='chat-pane-desktop-surface']")].map((surface) => ({
				shown: surface.checkVisibility(),
				image: getComputedStyle(surface).backgroundImage,
			}));
		const shown = () => surfaces().find((surface) => surface.shown)?.image;
		const hidden = () => surfaces().find((surface) => !surface.shown)?.image;
		const open = (workSessionId: string) => win().methods.openWorkSession({ workSessionId });

		// #F87171 and #34D399, as the browser reports a colour mixed in sRGB.
		const red = "0.972549 0.443137 0.443137";
		const green = "0.203922 0.827451 0.6";
		await vi.waitFor(() => expect(shown()).toContain(red));
		await open("wses_green");
		await vi.waitFor(() => expect(shown()).toContain(green));
		// The session left behind stays mounted, in its own workspace's colour.
		expect(hidden()).toContain(red);
		await open("wses_loose");
		await vi.waitFor(() => {
			expect(shown()).toContain("radial-gradient");
			expect(shown()).not.toContain(green);
			expect(shown()).not.toContain(red);
		});
		await host.renderer.commands.execute(`${manifest.id}/background-dots`);
	});

	it("moves windows from titlebar or window controls, resizes with min bounds, and shows shield", async () => {
		const initial = writeDesktopFrames(
			createLayout([{ id: "a", kind: "agent", title: "Agent" }], "a"),
			{
				"group:a": { x: 40, y: 50, width: 320, height: 240, zIndex: 1 },
			},
		);
		await renderWorkSessions({
			flags: { [DESKTOP_LAYOUT_FLAG]: true },
			workSessions: [SESSION],
			workspaces: [APP],
			activeWorkspaceId: APP.id,
			open: SESSION.id,
			panes: {
				[SESSION.id]: panesOf([paneRecord("a", "test.desktop/agent", { title: "Agent" })], {
					activePaneId: "a",
					arrangement: DESKTOP_ARRANGEMENT_ID,
					layout: serializeLayout(initial),
				}),
			},
			guests: [desktopPlugin, testPanesPlugin],
		});

		await expect.element(page.getByTestId("chat-pane-desktop-surface")).toBeVisible();
		const win = () => document.body.querySelector<HTMLElement>("[data-desktop-window='group:a']")!;

		// Drag from empty titlebar region.
		const dragHandle = document.body.querySelector<HTMLElement>(
			"[data-qa-id='chat-pane-group-drag-group:a']",
		)!;
		fireEvent.pointerDown(dragHandle, { button: 0, pointerId: 1, clientX: 200, clientY: 60 });
		expect(
			document.body.querySelector("[data-qa-id='chat-pane-desktop-interaction-shield']"),
		).not.toBeNull();
		fireEvent.pointerMove(window, { pointerId: 1, clientX: 280, clientY: 110 });
		fireEvent.pointerUp(window, { pointerId: 1, clientX: 280, clientY: 110 });
		expect(Number.parseFloat(win().style.left)).toBe(120);
		expect(Number.parseFloat(win().style.top)).toBe(100);

		// Drag from window controls (over pin button) moves window without toggling pin.
		const pinButton = document.body.querySelector<HTMLElement>(
			"[data-qa-id='chat-pane-pin-group:a']",
		)!;
		fireEvent.pointerDown(pinButton, { button: 0, pointerId: 2, clientX: 140, clientY: 115 });
		fireEvent.pointerMove(window, { pointerId: 2, clientX: 190, clientY: 155 });
		fireEvent.pointerUp(window, { pointerId: 2, clientX: 190, clientY: 155 });
		fireEvent.click(pinButton);
		expect(Number.parseFloat(win().style.left)).toBe(170);
		expect(Number.parseFloat(win().style.top)).toBe(140);
		expect(win().dataset.pinned).toBeUndefined();

		// Resize from se corner, then shrink past min from nw corner.
		const se = document.body.querySelector<HTMLElement>(
			"[data-qa-id='chat-pane-window-resize-group:a-se']",
		)!;
		fireEvent.pointerDown(se, { button: 0, pointerId: 3, clientX: 490, clientY: 380 });
		fireEvent.pointerMove(window, { pointerId: 3, clientX: 550, clientY: 420 });
		fireEvent.pointerUp(window, { pointerId: 3, clientX: 550, clientY: 420 });
		expect(Number.parseFloat(win().style.width)).toBe(380);
		expect(Number.parseFloat(win().style.height)).toBe(280);

		const nw = document.body.querySelector<HTMLElement>(
			"[data-qa-id='chat-pane-window-resize-group:a-nw']",
		)!;
		fireEvent.pointerDown(nw, { button: 0, pointerId: 4, clientX: 170, clientY: 140 });
		fireEvent.pointerMove(window, { pointerId: 4, clientX: 900, clientY: 900 });
		fireEvent.pointerUp(window, { pointerId: 4, clientX: 900, clientY: 900 });
		expect(Number.parseFloat(win().style.width)).toBe(PANE_MIN_WIDTH);
		expect(Number.parseFloat(win().style.height)).toBe(DESKTOP_WINDOW_MIN_HEIGHT);
	});

	it("raises background portaled pane bodies and background iframe windows, and pins always-on-top", async () => {
		const initial = writeDesktopFrames(
			createLayout(
				[
					{ id: "a", kind: "agent", title: "Agent" },
					{ id: "f", kind: "tool", title: "Embedded" },
				],
				"f",
			),
			{
				"group:a": { x: 20, y: 20, width: 320, height: 240, zIndex: 1 },
				"group:f": { x: 140, y: 60, width: 320, height: 240, zIndex: 2 },
			},
		);
		await renderWorkSessions({
			flags: { [DESKTOP_LAYOUT_FLAG]: true },
			workSessions: [SESSION],
			workspaces: [APP],
			activeWorkspaceId: APP.id,
			open: SESSION.id,
			panes: {
				[SESSION.id]: panesOf(
					[
						paneRecord("a", "test.desktop/agent", { title: "Agent" }),
						paneRecord("f", "test.desktop/frame", { title: "Embedded" }),
					],
					{
						activePaneId: "f",
						arrangement: DESKTOP_ARRANGEMENT_ID,
						layout: serializeLayout(initial),
					},
				),
			},
			guests: [desktopPlugin, testPanesPlugin],
		});

		await expect.element(page.getByTestId("chat-pane-desktop-surface")).toBeVisible();
		const winA = () => document.body.querySelector<HTMLElement>("[data-desktop-window='group:a']")!;
		const winF = () => document.body.querySelector<HTMLElement>("[data-desktop-window='group:f']")!;

		// Clicking inside the portaled body of background window A raises it above F.
		const bodyA = document.body.querySelector<HTMLElement>("[data-qa-id='pane-body-a']")!;
		fireEvent.pointerDown(bodyA, { button: 0 });
		expect(Number(winA().dataset.windowZ)).toBeGreaterThan(Number(winF().dataset.windowZ));

		// Now F is in the background with an iframe, so its focus shield is active and clicking it raises F.
		const shieldF = document.body.querySelector<HTMLElement>(
			"[data-qa-id='chat-pane-window-focus-shield-group:f']",
		)!;
		expect(getComputedStyle(shieldF).display).toBe("block");
		fireEvent.pointerDown(shieldF, { button: 0 });
		expect(Number(winF().dataset.windowZ)).toBeGreaterThan(Number(winA().dataset.windowZ));

		// Pin A so it stays above F even after clicking F.
		await page.getByTestId("chat-pane-pin-group:a").click();
		expect(Number(winA().dataset.windowZ)).toBeGreaterThanOrEqual(DESKTOP_PINNED_Z_BASE);
		fireEvent.pointerDown(winF(), { button: 0 });
		expect(Number(winA().dataset.windowZ)).toBeGreaterThan(Number(winF().dataset.windowZ));
	});

	it("maximizes, minimizes into right-hand dock columns without unmounting, stays on RHS on resize, and restores on click", async () => {
		let initial = createLayout(
			[
				{ id: "a", kind: "agent", title: "Agent" },
				{ id: "b", kind: "tool", title: "Terminal" },
				{ id: "c", kind: "tool", title: "Browser" },
				{ id: "d", kind: "tool", title: "Files" },
			],
			"a",
		);
		initial = movePaneToGroup(initial, "b", "group:a");
		initial = writeDesktopFrames(initial, {
			"group:a": { x: 30, y: 40, width: 320, height: 240, zIndex: 3 },
			"group:c": { x: 370, y: 40, width: 280, height: 220, zIndex: 2 },
			"group:d": { x: 60, y: 300, width: 280, height: 220, zIndex: 1 },
		});
		await renderWorkSessions({
			flags: { [DESKTOP_LAYOUT_FLAG]: true },
			workSessions: [SESSION],
			workspaces: [APP],
			activeWorkspaceId: APP.id,
			open: SESSION.id,
			panes: {
				[SESSION.id]: panesOf(
					[
						paneRecord("a", "test.desktop/agent", { title: "Agent" }),
						paneRecord("b", "test.desktop/terminal", { title: "Terminal" }),
						paneRecord("c", "test.desktop/terminal", { title: "Browser" }),
						paneRecord("d", "test.desktop/terminal", { title: "Files" }),
					],
					{
						activePaneId: "b",
						arrangement: DESKTOP_ARRANGEMENT_ID,
						layout: serializeLayout(initial),
					},
				),
			},
			guests: [desktopPlugin, testPanesPlugin],
		});

		const surface = page.getByTestId("chat-pane-desktop-surface");
		await expect.element(surface).toBeVisible();
		// Desktop surface isolates its stacking context so window z-indices never cover app top-bar dropdowns.
		expect(getComputedStyle(surface.element()).isolation).toBe("isolate");
		const winA = () => document.body.querySelector<HTMLElement>("[data-desktop-window='group:a']")!;
		const winC = () => document.body.querySelector<HTMLElement>("[data-desktop-window='group:c']")!;
		const winD = () => document.body.querySelector<HTMLElement>("[data-desktop-window='group:d']")!;
		const bodyA = document.body.querySelector("[data-qa-id='pane-body-a']");

		// Maximize a desktop window and restore it.
		await page.getByTestId("chat-pane-maximize-group:a").click();
		expect(winA().style.left).toBe("");
		await page.getByTestId("chat-pane-maximize-group:a").click();
		expect(Number.parseFloat(winA().style.left)).toBe(30);

		// Minimize three windows out of creation order (d -> c -> a); each appends to the bottom of the RHS column.
		await page.getByTestId("chat-pane-minimize-group:d").click();
		// Minimized cards sit underneath open floating windows on the canvas.
		expect(Number(winD().dataset.windowZ)).toBeLessThan(Number(winA().dataset.windowZ));
		await page.getByTestId("chat-pane-minimize-group:c").click();
		await page.getByTestId("chat-pane-minimize-group:a").click();
		expect(winA().dataset.minimized).toBe("true");
		expect(winA().getAnimations().length).toBeGreaterThan(0);
		expect(document.body.querySelector("[data-qa-id='pane-body-a']")).toBe(bodyA);
		const chipA = page.getByTestId("chat-pane-minimized-chip-group:a");
		await expect.element(chipA).toBeVisible();
		await expect.element(chipA).toHaveTextContent("Terminal+1");

		// Anchored to the bottom-right corner and stacked bottom-up in minimize order (d on floor, a on top).
		expect(winA().style.left).toBe("");
		expect(winA().style.top).toBe("");
		expect(Number.parseFloat(winD().style.right)).toBe(12);
		expect(Number.parseFloat(winD().style.bottom)).toBe(12);
		expect(winD().dataset.minimizedColumn).toBe("0");
		expect(winD().dataset.minimizedRow).toBe("0");
		expect(winC().dataset.minimizedColumn).toBe("0");
		expect(winC().dataset.minimizedRow).toBe("1");
		expect(winA().dataset.minimizedColumn).toBe("0");
		expect(winA().dataset.minimizedRow).toBe("2");
		expect(Number.parseFloat(winA().style.bottom)).toBeGreaterThan(
			Number.parseFloat(winC().style.bottom),
		);

		// Shrinking the desktop surface height wraps the 3rd chip (a) into column 1 to the left while staying bottom-right.
		const surfaceEl = surface.element() as HTMLElement;
		surfaceEl.style.flex = "none";
		surfaceEl.style.height = "120px";
		surfaceEl.style.width = "640px";
		await expect.poll(() => winA().dataset.minimizedColumn).toBe("1");
		expect(winA().dataset.minimizedRow).toBe("0");
		expect(Number.parseFloat(winA().style.right)).toBeGreaterThan(
			Number.parseFloat(winD().style.right),
		);
		await expect.poll(() => winD().getAnimations().length).toBe(0);
		const surfaceRect = surfaceEl.getBoundingClientRect();
		const chipDRect = winD().getBoundingClientRect();
		expect(Math.abs(surfaceRect.right - chipDRect.right - 12)).toBeLessThanOrEqual(2);
		expect(Math.abs(surfaceRect.bottom - chipDRect.bottom - 12)).toBeLessThanOrEqual(2);

		// Restore surface height and click the minimized chip directly to animate and unfold back to its saved frame.
		surfaceEl.style.flex = "";
		surfaceEl.style.height = "";
		surfaceEl.style.width = "";
		await chipA.click();
		expect(winA().dataset.minimized).toBeUndefined();
		expect(winA().getAnimations().length).toBeGreaterThan(0);
		expect(Number.parseFloat(winA().style.left)).toBe(30);
		expect(Number.parseFloat(winA().style.top)).toBe(40);
		expect(Number.parseFloat(winA().style.width)).toBe(320);
		expect(Number.parseFloat(winA().style.height)).toBe(240);
	});

	it("tears a tab off, flushes pending split before opening an agent, and seeds frames on move-pane-right", async () => {
		let initial = createLayout(
			[
				{ id: "a", kind: "agent", title: "Agent" },
				{ id: "b", kind: "tool", title: "Terminal" },
			],
			"a",
		);
		initial = movePaneToGroup(initial, "b", "group:a");
		initial = writeDesktopFrames(initial, {
			"group:a": { x: 20, y: 20, width: 320, height: 240, zIndex: 1 },
		});
		const { calls } = await renderWorkSessions({
			flags: { [DESKTOP_LAYOUT_FLAG]: true },
			workSessions: [SESSION],
			workspaces: [APP],
			activeWorkspaceId: APP.id,
			open: SESSION.id,
			panes: {
				[SESSION.id]: panesOf(
					[
						paneRecord("a", "test.desktop/agent", { title: "Agent" }),
						paneRecord("b", "test.desktop/terminal", { title: "Terminal" }),
					],
					{
						activePaneId: "a",
						arrangement: DESKTOP_ARRANGEMENT_ID,
						layout: serializeLayout(initial),
					},
				),
			},
			guests: [desktopPlugin, testPanesPlugin],
		});

		await expect.element(page.getByTestId("chat-pane-desktop-surface")).toBeVisible();
		const surfaceRect = document.body
			.querySelector<HTMLElement>("[data-qa-id='chat-pane-desktop-surface']")!
			.getBoundingClientRect();
		const termTab = document.body.querySelector<HTMLElement>("[data-qa-id='chat-pane-tab-b']")!;

		const dropX = surfaceRect.right - 40;
		const dropY = surfaceRect.bottom - 40;
		const detachDrag = startTabDrag(termTab);
		detachDrag.move(dropX, dropY);
		detachDrag.dropAt(dropX, dropY);
		expect(document.body.querySelectorAll("[data-desktop-window]")).toHaveLength(2);

		// Immediately open a new Agent in the original window before the 150ms debounce fires.
		const origWindow = document.body.querySelector<HTMLElement>("[data-desktop-window='group:a']")!;
		fireEvent.click(origWindow.querySelector<HTMLElement>("[data-qa-id='chat-pane-add-tab']")!);
		await page.getByTestId("chat-pane-add-menu-test.desktop/agent").click();

		await vi.waitFor(() => expect(calls.openPane).toHaveBeenCalled());
		expect(calls.setLayout).toHaveBeenCalled();
		expect(calls.setLayout.mock.invocationCallOrder[0]!).toBeLessThan(
			calls.openPane.mock.invocationCallOrder[0]!,
		);
		const saved = parseLayoutJson(calls.setLayout.mock.lastCall?.[0])!;
		expect(saved.groups.map((group) => group.id)).toEqual(["group:a", "group:b"]);
		expect(readDesktopFrames(saved)["group:b"]).toBeDefined();
	});

	it("seeds desktop frames via onAfterDrop on move-pane-right and cancels a drag on Escape", async () => {
		let initial = createLayout(
			[
				{ id: "a", kind: "agent", title: "Agent" },
				{ id: "b", kind: "tool", title: "Terminal" },
			],
			"b",
		);
		initial = movePaneToGroup(initial, "b", "group:a");
		initial = writeDesktopFrames(initial, {
			"group:a": { x: 20, y: 20, width: 320, height: 240, zIndex: 1 },
		});
		const { calls, run } = await renderWorkSessions({
			flags: { [DESKTOP_LAYOUT_FLAG]: true },
			workSessions: [SESSION],
			workspaces: [APP],
			activeWorkspaceId: APP.id,
			open: SESSION.id,
			panes: {
				[SESSION.id]: panesOf(
					[
						paneRecord("a", "test.desktop/agent", { title: "Agent" }),
						paneRecord("b", "test.desktop/terminal", { title: "Terminal" }),
					],
					{
						activePaneId: "b",
						arrangement: DESKTOP_ARRANGEMENT_ID,
						layout: serializeLayout(initial),
					},
				),
			},
			guests: [desktopPlugin, testPanesPlugin],
		});

		await expect.element(page.getByTestId("chat-pane-desktop-surface")).toBeVisible();
		await run("move-pane-right", { paneId: "b" });
		await vi.waitFor(() => expect(calls.setLayout).toHaveBeenCalled());
		const saved = parseLayoutJson(calls.setLayout.mock.lastCall?.[0])!;
		expect(saved.groups.map((group) => group.id)).toEqual(["group:a", "group:b"]);
		expect(readDesktopFrames(saved)["group:a"]).toBeDefined();
		expect(readDesktopFrames(saved)["group:b"]).toBeDefined();

		// Starting a move and pressing Escape cancels and restores the window's position.
		const winA = document.body.querySelector<HTMLElement>("[data-desktop-window='group:a']")!;
		const dragHandle = document.body.querySelector<HTMLElement>(
			"[data-qa-id='chat-pane-group-drag-group:a']",
		)!;
		fireEvent.pointerDown(dragHandle, { button: 0, pointerId: 9, clientX: 200, clientY: 30 });
		fireEvent.pointerMove(window, { pointerId: 9, clientX: 360, clientY: 160 });
		expect(Number.parseFloat(winA.style.left)).toBe(180);
		fireEvent.keyDown(window, { key: "Escape" });
		expect(Number.parseFloat(winA.style.left)).toBe(20);
	});

	it("falls back cleanly to tiles when kilo.work-session-desktop is not loaded (removability)", async () => {
		await renderWorkSessions({
			workSessions: [SESSION],
			workspaces: [APP],
			activeWorkspaceId: APP.id,
			open: SESSION.id,
			panes: {
				[SESSION.id]: panesOf([paneRecord("a", "test.desktop/agent", { title: "Agent" })], {
					activePaneId: "a",
					arrangement: DESKTOP_ARRANGEMENT_ID,
				}),
			},
			guests: [testPanesPlugin],
		});

		await expect.element(page.getByTestId("kilo-chat-pane-canvas")).toBeVisible();
		await expect
			.element(page.getByTestId("kilo-chat-pane-canvas"))
			.toHaveAttribute("data-arrangement", "tiles");
		await expect.element(page.getByTestId("pane-body-a")).toBeVisible();
	});

	it("saves and restores desktop window positions, sizes, pins, and minimized state via layout presets", async () => {
		let initial = createLayout(
			[
				{ id: "a", kind: "agent", title: "Agent" },
				{ id: "b", kind: "tool", title: "Terminal" },
			],
			"a",
		);
		initial = togglePin(initial, "group:a");
		initial = writeDesktopFrames(initial, {
			"group:a": { x: 40, y: 50, width: 360, height: 260, zIndex: DESKTOP_PINNED_Z_BASE + 1 },
			"group:b": { x: 480, y: 120, width: 340, height: 240, zIndex: 1, minimized: true },
		});

		const { main } = await renderWorkSessions({
			flags: { [DESKTOP_LAYOUT_FLAG]: true, [CHAT_LAYOUTS_FLAG]: true },
			workSessions: [SESSION],
			workspaces: [APP],
			activeWorkspaceId: APP.id,
			open: SESSION.id,
			presets: [],
			defaultPresetId: null,
			panes: {
				[SESSION.id]: panesOf(
					[
						paneRecord("a", "test.desktop/agent", { title: "Agent" }),
						paneRecord("b", "test.desktop/terminal", { title: "Terminal" }),
					],
					{
						activePaneId: "a",
						arrangement: DESKTOP_ARRANGEMENT_ID,
						layout: serializeLayout(initial),
					},
				),
			},
			guests: [desktopPlugin, testPanesPlugin],
		});

		await expect.element(page.getByTestId("chat-pane-desktop-surface")).toBeVisible();

		// Drag window A immediately before saving (tests flushing pending desktop drags before capture).
		const dragHandle = document.body.querySelector<HTMLElement>(
			"[data-qa-id='chat-pane-group-drag-group:a']",
		)!;
		fireEvent.pointerDown(dragHandle, { button: 0, pointerId: 1, clientX: 200, clientY: 60 });
		fireEvent.pointerMove(window, { pointerId: 1, clientX: 260, clientY: 100 });
		fireEvent.pointerUp(window, { pointerId: 1, clientX: 260, clientY: 100 });

		await page.getByTestId("chat-layouts-menu").click();
		await page.getByTestId("chat-layout-save-current").click();
		await page.getByTestId("chat-layout-name").fill("Floating desk");
		await page.getByTestId("chat-layout-save").click();
		await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

		const savedPreset = main.presets().state.presets[0]!;
		expect(savedPreset.template.arrangement).toBe(DESKTOP_ARRANGEMENT_ID);
		expect(savedPreset.template.arrangementData).toEqual({
			[DESKTOP_ARRANGEMENT_ID]: {
				frames: {
					"group-1": { x: 100, y: 90, width: 360, height: 260, zIndex: DESKTOP_PINNED_Z_BASE + 1 },
					"group-2": { x: 480, y: 120, width: 340, height: 240, zIndex: 1, minimized: true },
				},
			},
		});

		// Switch out to tiles, then apply the saved preset and confirm desktop geometry is restored.
		await page.getByTestId("chat-layouts-menu").click();
		await page.getByTestId("chat-pane-arrangement-tiles").click();
		await expect.element(page.getByTestId("kilo-chat-pane-canvas")).toBeVisible();

		await page.getByTestId("chat-layouts-menu").click();
		await page.getByTestId(`chat-layout-apply-${savedPreset.id}`).click();
		await expect.element(page.getByTestId("chat-pane-desktop-surface")).toBeVisible();

		const win1 = document.body.querySelector<HTMLElement>(
			"[data-desktop-window='preset:group-1']",
		)!;
		const win2 = document.body.querySelector<HTMLElement>(
			"[data-desktop-window='preset:group-2']",
		)!;
		expect(Number.parseFloat(win1.style.left)).toBe(100);
		expect(Number.parseFloat(win1.style.top)).toBe(90);
		expect(Number.parseFloat(win1.style.width)).toBe(360);
		expect(Number.parseFloat(win1.style.height)).toBe(260);
		expect(Number(win1.dataset.windowZ)).toBeGreaterThanOrEqual(DESKTOP_PINNED_Z_BASE);
		expect(win2.dataset.minimized).toBe("true");
		expect(Number.parseFloat(win2.style.right)).toBe(12);
		expect(Number.parseFloat(win2.style.bottom)).toBe(12);
		await page.getByTestId("chat-pane-minimized-chip-preset:group-2").click();
		expect(win2.dataset.minimized).toBeUndefined();
		expect(Number.parseFloat(win2.style.left)).toBe(480);
		expect(Number.parseFloat(win2.style.top)).toBe(120);
		expect(Number.parseFloat(win2.style.width)).toBe(340);
		expect(Number.parseFloat(win2.style.height)).toBe(240);
	});

	it("restores saved desktop window frames when applying a default layout to a new empty work session", async () => {
		const {
			panesState,
			run,
			window: win,
		} = await renderWorkSessions({
			flags: { [DESKTOP_LAYOUT_FLAG]: true, [CHAT_LAYOUTS_FLAG]: true },
			workSessions: [SESSION],
			workspaces: [APP],
			activeWorkspaceId: APP.id,
			presets: [
				{
					id: "desk",
					name: "Floating desk",
					template: {
						version: 2,
						arrangement: DESKTOP_ARRANGEMENT_ID,
						activePaneId: "slot-1",
						slots: [
							{ id: "slot-1", kind: "test.desktop/agent" },
							{ id: "slot-2", kind: "test.desktop/terminal" },
						],
						groups: [
							{ id: "group-1", tabs: ["slot-1"], activePaneId: "slot-1", width: 480, pinned: true },
							{
								id: "group-2",
								tabs: ["slot-2"],
								activePaneId: "slot-2",
								width: 360,
								pinned: false,
							},
						],
						arrangementData: {
							[DESKTOP_ARRANGEMENT_ID]: {
								frames: {
									"group-1": {
										x: 100,
										y: 90,
										width: 360,
										height: 260,
										zIndex: DESKTOP_PINNED_Z_BASE + 1,
									},
									"group-2": {
										x: 480,
										y: 120,
										width: 340,
										height: 240,
										zIndex: 1,
										minimized: true,
									},
								},
							},
						},
					},
				},
			],
			defaultPresetId: "desk",
			guests: [desktopPlugin, testPanesPlugin],
		});

		await expect.element(page.getByTestId("workbench-launcher")).toBeVisible();
		await run("new-empty-work-session");
		await vi.waitFor(() => expect(win().getState().activeWorkSessionId).not.toBeNull());
		const createdId = win().getState().activeWorkSessionId!;
		await vi.waitFor(() => expect(panesState(createdId)?.arrangement).toBe(DESKTOP_ARRANGEMENT_ID));
		await expect.element(page.getByTestId("chat-pane-desktop-surface")).toBeVisible();

		const createdLayout = parseLayoutJson(panesState(createdId)?.layout)!;
		expect(readDesktopFrames(createdLayout)).toEqual({
			"preset:group-1": {
				x: 100,
				y: 90,
				width: 360,
				height: 260,
				zIndex: DESKTOP_PINNED_Z_BASE + 1,
			},
			"preset:group-2": { x: 480, y: 120, width: 340, height: 240, zIndex: 1, minimized: true },
		});
	});
});
