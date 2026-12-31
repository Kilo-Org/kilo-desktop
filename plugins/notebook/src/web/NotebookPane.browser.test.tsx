import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { Pane } from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	NOTEBOOK_THEME_MESSAGE_TYPE,
	NOTEBOOK_THEME_READY_MESSAGE_TYPE,
} from "../contracts/index.js";
import {
	AVAILABLE,
	bootNotebookHost,
	NOTEBOOK_ID,
	SIGNED_IN,
	SIGNED_OUT,
	type NotebookHostOptions,
} from "../test/notebook-host.js";
import { notebookPane, SESSION_ID } from "../test/sessions-host.js";

const WAIT = { timeout: 5_000 };
const DESKTOP_ORIGIN = "kilo-desktop://notebook";

const frame = () => document.querySelector<HTMLIFrameElement>('[data-qa-id="notebook-frame"]');

async function renderPane(
	pane: Pane,
	options: NotebookHostOptions = {},
	directory: string | null = null,
) {
	const host = await bootNotebookHost({ ...options, panes: [pane] });
	const view = host.renderPane({ pane, directory });
	return { ...host, ...view };
}

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("the Notebook pane", () => {
	it("asks a signed-out person to sign in instead of showing the notebook", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", DESKTOP_ORIGIN);
		const host = await renderPane(notebookPane("pane_a", { notebookId: NOTEBOOK_ID }), {
			account: SIGNED_OUT,
		});

		await expect.element(page.getByTestId("kilo-auth-gate-signin")).toBeVisible();
		await expect
			.element(page.getByText("Notebooks requires a Kilo account. Sign in to continue."))
			.toBeVisible();
		expect(document.querySelector('[data-qa-id="notebook-view"]')).toBeNull();
		expect(host.calls.status).toBe(0);

		await page.getByTestId("kilo-auth-gate-sign-in-button").click();
		await vi.waitFor(() => expect(host.signIns).toHaveLength(1), WAIT);
		await host.setAccount(SIGNED_IN);
		await expect.element(page.getByTestId("notebook-frame")).toBeVisible();
	});

	it("shows its loading state until sign-in is known", async () => {
		await renderPane(notebookPane("pane_a", { notebookId: NOTEBOOK_ID }), {
			account: { ...SIGNED_IN, signedIn: null, connection: "pending" },
		});

		await expect.element(page.getByTestId("notebook-view-loading")).toBeVisible();
	});

	it("keeps the button on Account settings while a device sign-in shows an error", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", DESKTOP_ORIGIN);
		const host = await renderPane(notebookPane("pane_a", { notebookId: NOTEBOOK_ID }), {
			account: {
				...SIGNED_OUT,
				deviceSignIn: { status: "error", error: "The code expired." },
			},
		});

		const button = page.getByTestId("kilo-auth-gate-sign-in-button");
		await expect.element(button).toHaveTextContent("Continue in Account settings");
		await expect
			.element(page.getByText("Notebooks needs you to finish connecting Kilo in Account settings."))
			.toBeVisible();

		await button.click();
		await vi.waitFor(() => expect(host.settingsOpened).toEqual(["kilo.shell/account"]), WAIT);
		// The device flow already runs in Account settings; a second sign-in must not start.
		expect(host.signIns).toHaveLength(0);
	});

	it("retries a sign-out that did not finish", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", DESKTOP_ORIGIN);
		const host = await renderPane(notebookPane("pane_a", { notebookId: NOTEBOOK_ID }), {
			account: { ...SIGNED_OUT, signOutError: "Sign-out didn’t finish; retry" },
		});

		const button = page.getByTestId("kilo-auth-gate-sign-in-button");
		await expect.element(button).toHaveTextContent("Retry sign out");
		await expect
			.element(page.getByText("Notebooks needs you to finish signing out of Kilo."))
			.toBeVisible();

		await button.click();
		await vi.waitFor(() => expect(host.signOuts).toHaveLength(1), WAIT);
		expect(host.signIns).toHaveLength(0);
	});

	it("gates the notebook with Retry sign out when signOutError is set while still signed in", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", DESKTOP_ORIGIN);
		const host = await renderPane(notebookPane("pane_a", { notebookId: NOTEBOOK_ID }), {
			account: { ...SIGNED_IN, signOutError: "Sign-out didn’t finish; retry" },
		});

		await expect.element(page.getByTestId("kilo-auth-gate-signin")).toBeVisible();
		expect(document.querySelector('[data-qa-id="notebook-frame"]')).toBeNull();
		const button = page.getByTestId("kilo-auth-gate-sign-in-button");
		await expect.element(button).toHaveTextContent("Retry sign out");

		await button.click();
		await vi.waitFor(() => expect(host.signOuts).toHaveLength(1), WAIT);
		await vi.waitFor(() => expect(host.settingsOpened).toEqual(["kilo.shell/account"]), WAIT);
		expect(host.signIns).toHaveLength(0);
	});

	it("preserves the unsaved close guard and exact iframe across sign-out fence transitions", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", DESKTOP_ORIGIN);
		const pane = notebookPane("pane_a", { notebookId: NOTEBOOK_ID });
		const host = await renderPane(pane, { account: SIGNED_IN });
		await expect.element(page.getByTestId("notebook-frame")).toBeVisible();
		const iframeBefore = frame();
		expect(iframeBefore).not.toBeNull();
		const frameWindow = iframeBefore!.contentWindow!;
		const channel = new MessageChannel();
		const openPort = vi.spyOn(host.sdk.ports, "open").mockReturnValue(channel.port1);
		const postMessage = vi.spyOn(frameWindow, "postMessage").mockImplementation(() => {});
		try {
			window.dispatchEvent(
				new MessageEvent("message", {
					origin: DESKTOP_ORIGIN,
					source: frameWindow,
					data: { type: "nteract:electron-host-ready", protocolVersion: 1 },
				}),
			);
			expect(openPort).toHaveBeenCalledTimes(1);
			// Fence arrives before the dirty broadcast lands: the connected iframe must still survive.
			await host.setAccount({ ...SIGNED_IN, signOutError: "Sign-out didn’t finish; retry" });
			await host.setDirty(NOTEBOOK_ID, true);

			await expect.element(page.getByTestId("kilo-auth-gate-signin")).toBeVisible();
			// Exact same iframe node survives (no remount) while hidden and inert.
			expect(frame()).toBe(iframeBefore);
			// Even if a fenced refresh flips raw signedIn to false, the connected iframe stays alive.
			await host.setAccount({ ...SIGNED_OUT, signOutError: "Sign-out didn’t finish; retry" });
			expect(frame()).toBe(iframeBefore);
			const closing = host.canClose(pane);
			await expect.element(page.getByRole("button", { name: "Save" })).toBeVisible();
			await page.getByRole("button", { name: "Save" }).click();
			await expect(closing).resolves.toBe(true);
			expect(host.calls.save).toEqual([{ notebookId: NOTEBOOK_ID }]);
		} finally {
			postMessage.mockRestore();
			openPort.mockRestore();
			channel.port1.close();
			channel.port2.close();
		}
	});

	it("unmounts an iframe that has not completed its host-port handshake when fenced", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", DESKTOP_ORIGIN);
		const pane = notebookPane("pane_unconnected", { notebookId: NOTEBOOK_ID });
		const host = await renderPane(pane, { account: SIGNED_IN });
		await expect.element(page.getByTestId("notebook-frame")).toBeVisible();
		const frameWindow = frame()!.contentWindow!;
		const openPort = vi.spyOn(host.sdk.ports, "open");
		try {
			await host.setAccount({ ...SIGNED_IN, signOutError: "Sign-out didn’t finish; retry" });
			await expect.element(page.getByTestId("kilo-auth-gate-signin")).toBeVisible();
			expect(frame()).toBeNull();
			window.dispatchEvent(
				new MessageEvent("message", {
					origin: DESKTOP_ORIGIN,
					source: frameWindow,
					data: { type: "nteract:electron-host-ready", protocolVersion: 1 },
				}),
			);
			expect(openPort).not.toHaveBeenCalled();
		} finally {
			openPort.mockRestore();
		}
	});

	it("does not keep a starting notebook mounted when a sign-out fence lands before its iframe exists", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", DESKTOP_ORIGIN);
		let resolveStatus!: (value: typeof AVAILABLE) => void;
		const status = new Promise<typeof AVAILABLE>((resolve) => {
			resolveStatus = resolve;
		});
		const pane = notebookPane("pane_starting", { notebookId: NOTEBOOK_ID });
		const host = await renderPane(pane, {
			account: SIGNED_IN,
			notebooks: { status: () => status },
		});
		await expect.element(page.getByTestId("notebook-runtime-starting")).toBeVisible();
		await host.setAccount({ ...SIGNED_IN, signOutError: "Sign-out didn’t finish; retry" });
		resolveStatus(AVAILABLE);
		await status;
		// Flush another kernel round-trip so any still-mounted status().then() would have rendered.
		await host.setAccount({ ...SIGNED_IN, signOutError: "Sign-out didn’t finish; retry again" });

		await expect.element(page.getByTestId("kilo-auth-gate-signin")).toBeVisible();
		expect(document.querySelector('[data-qa-id="notebook-frame"]')).toBeNull();
	});

	it("does not mount a frame when a pane resolves its notebook id after a sign-out fence lands", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", DESKTOP_ORIGIN);
		const unresolved = notebookPane("pane_resolving", { notebookOpenState: "opening" });
		const host = await renderPane(unresolved, { account: SIGNED_IN });
		await expect.element(page.getByTestId("notebook-file-opening")).toBeVisible();
		await host.setAccount({ ...SIGNED_IN, signOutError: "Sign-out didn’t finish; retry" });
		host.rerenderPane({ pane: notebookPane("pane_resolving", { notebookId: NOTEBOOK_ID }) });
		// Flush kernel round-trip so any cold-mounted pane would have queried status() and rendered.
		await host.setAccount({ ...SIGNED_IN, signOutError: "Sign-out didn’t finish; retry again" });

		await expect.element(page.getByTestId("kilo-auth-gate-signin")).toBeVisible();
		expect(host.calls.status).toBe(0);
		expect(document.querySelector('[data-qa-id="notebook-frame"]')).toBeNull();
	});

	it.each([
		{
			name: "shows the right-side rail with its drawer initially collapsed when supported",
			capabilities: ["presentation.rail"] as unknown,
			presentation: { rail: { visible: true, side: "right", initialCollapsed: true } },
		},
		{ name: "omits rail configuration when capabilities are absent", capabilities: undefined },
		{
			name: "omits rail configuration when its capability is absent",
			capabilities: ["another.capability"],
		},
		{ name: "does not accept a string as a capability list", capabilities: "presentation.rail" },
	])("$name", async ({ capabilities, presentation }) => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", DESKTOP_ORIGIN);
		const host = await renderPane(notebookPane("pane_a", { notebookId: NOTEBOOK_ID }));
		await expect.element(page.getByTestId("notebook-frame")).toBeVisible();
		const frameWindow = frame()!.contentWindow!;
		const channel = new MessageChannel();
		const openPort = vi.spyOn(host.sdk.ports, "open").mockReturnValue(channel.port1);
		const postMessage = vi.spyOn(frameWindow, "postMessage").mockImplementation(() => {});
		try {
			window.dispatchEvent(
				new MessageEvent("message", {
					origin: DESKTOP_ORIGIN,
					source: frameWindow,
					data: { type: "nteract:electron-host-ready", protocolVersion: 1, capabilities },
				}),
			);
			expect(openPort).toHaveBeenCalledExactlyOnceWith("host", {
				notebookId: NOTEBOOK_ID,
				workSessionId: SESSION_ID,
				title: "Notebook",
			});
			expect(postMessage).toHaveBeenCalledExactlyOnceWith(
				{
					type: "nteract:electron-host-connect",
					bootstrap: {
						protocolVersion: 1,
						outputDocumentUrl: `${DESKTOP_ORIGIN}/output-frame.html`,
						...(presentation ? { presentation } : {}),
					},
				},
				DESKTOP_ORIGIN,
				[channel.port1],
			);
		} finally {
			postMessage.mockRestore();
			openPort.mockRestore();
			channel.port1.close();
			channel.port2.close();
		}
	});

	it("ignores a host-ready handshake from a foreign origin or source", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", DESKTOP_ORIGIN);
		const host = await renderPane(notebookPane("pane_a", { notebookId: NOTEBOOK_ID }));
		await expect.element(page.getByTestId("notebook-frame")).toBeVisible();
		const frameWindow = frame()!.contentWindow!;
		const openPort = vi.spyOn(host.sdk.ports, "open");
		const ready = { type: "nteract:electron-host-ready", protocolVersion: 1 };

		window.dispatchEvent(
			new MessageEvent("message", {
				origin: "https://evil.example",
				source: frameWindow,
				data: ready,
			}),
		);
		window.dispatchEvent(
			new MessageEvent("message", { origin: DESKTOP_ORIGIN, source: window, data: ready }),
		);
		window.dispatchEvent(
			new MessageEvent("message", {
				origin: DESKTOP_ORIGIN,
				source: frameWindow,
				data: { ...ready, protocolVersion: 99 },
			}),
		);

		expect(openPort).not.toHaveBeenCalled();
		openPort.mockRestore();
	});

	it("passes a file notebook's path and the session's folder to its connection", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", DESKTOP_ORIGIN);
		const host = await renderPane(
			notebookPane("pane_a", {
				notebookId: NOTEBOOK_ID,
				notebookOpenState: "ready",
				notebookPath: "/projects/analysis.ipynb",
			}),
			{},
			"/projects",
		);
		await expect.element(page.getByTestId("notebook-frame")).toBeVisible();
		const channel = new MessageChannel();
		const openPort = vi.spyOn(host.sdk.ports, "open").mockReturnValue(channel.port1);
		const postMessage = vi
			.spyOn(frame()!.contentWindow!, "postMessage")
			.mockImplementation(() => {});

		window.dispatchEvent(
			new MessageEvent("message", {
				origin: DESKTOP_ORIGIN,
				source: frame()!.contentWindow,
				data: { type: "nteract:electron-host-ready", protocolVersion: 1 },
			}),
		);

		expect(openPort).toHaveBeenCalledWith("host", {
			notebookId: NOTEBOOK_ID,
			workSessionId: SESSION_ID,
			title: "Notebook",
			notebookPath: "/projects/analysis.ipynb",
			workingDirectory: "/projects",
		});
		expect(host.calls.setup).toEqual([]);
		postMessage.mockRestore();
		openPort.mockRestore();
		channel.port1.close();
		channel.port2.close();
	});

	it("shows a placeholder while nteract's bundle is not served from our protocol", async () => {
		await renderPane(notebookPane("pane_a", { notebookId: NOTEBOOK_ID }));

		await expect.element(page.getByTestId("notebook-placeholder")).toBeVisible();
		expect(frame()).toBeNull();
	});

	it("frames nteract's dev server when an origin is configured", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", "http://localhost:8737");
		const host = await renderPane(notebookPane("pane_a", { notebookId: NOTEBOOK_ID }));

		await expect.element(page.getByTestId("notebook-frame")).toBeVisible();
		expect(frame()?.getAttribute("src")).toBe(`http://localhost:8737/?notebook_id=${NOTEBOOK_ID}`);
		expect(host.calls.status).toBe(0);
	});

	it("frames origin's notebooks by their pane id, legacy prefix stripped", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", "http://localhost:8737");
		await renderPane(notebookPane(`notebook.notebook:${NOTEBOOK_ID}`));

		await expect.element(page.getByTestId("notebook-frame")).toBeVisible();
		expect(frame()?.getAttribute("src")).toBe(`http://localhost:8737/?notebook_id=${NOTEBOOK_ID}`);
	});

	it("asks main for a notebook while the pane has none, and shows it opening", async () => {
		const host = await renderPane(
			notebookPane("pane_a", { notebookOpenState: "opening", notebookPath: "/projects/a.ipynb" }),
		);

		await expect.element(page.getByTestId("notebook-file-opening")).toBeVisible();
		await vi.waitFor(
			() => expect(host.calls.resolve).toEqual([{ workSessionId: SESSION_ID, paneId: "pane_a" }]),
			WAIT,
		);
	});

	it("shows why a file could not be opened, without asking again", async () => {
		const host = await renderPane(
			notebookPane("pane_a", {
				notebookOpenError: "Could not open notebook: lock held",
				notebookOpenState: "error",
				notebookPath: "/projects/analysis.ipynb",
			}),
		);

		const error = page.getByTestId("notebook-file-open-error");
		await expect.element(error).toBeVisible();
		await expect.element(error.getByText("Could not open notebook: lock held")).toBeVisible();
		expect(host.calls.resolve).toEqual([]);
	});

	it("waits for the runtime, and offers to try again when it can't start", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", DESKTOP_ORIGIN);
		let answer: () => unknown = () => {
			throw new Error("spawn failed");
		};
		await renderPane(notebookPane("pane_a", { notebookId: NOTEBOOK_ID }), {
			notebooks: {
				status: async () => answer() as never,
			},
		});

		await expect.element(page.getByTestId("notebook-runtime-error")).toBeVisible();
		answer = () => ({
			availability: {
				status: "unavailable",
				reason: "The bundled runtimed daemon is unavailable.",
			},
			process: { status: "failed" },
			daemon: null,
		});
		await page.getByTestId("notebook-runtime-retry").click();
		await expect
			.element(page.getByText("The bundled runtimed daemon is unavailable."))
			.toBeVisible();
		answer = () => ({
			availability: { status: "unavailable" },
			process: { status: "starting" },
			daemon: null,
		});
		await page.getByTestId("notebook-runtime-retry").click();
		await expect
			.element(page.getByText("The notebook runtime daemon is unavailable."))
			.toBeVisible();
	});

	it("masks the mounted notebook frame with setup progress while creating the workspace conda env, then reveals the same frame", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", DESKTOP_ORIGIN);
		let finishSetup!: () => void;
		const host = await renderPane(
			notebookPane("pane_a", { notebookId: NOTEBOOK_ID }),
			{
				notebooks: {
					inspectEnvironment: () => ({
						status: "needs-create-default",
						workingDirectory: "/projects",
						envName: "projects",
						channels: ["defaults"],
						dependencies: ["ipykernel"],
					}),
					setupEnvironment: async (input) => {
						await host.setEnvHandover(input.notebookId, {
							status: "running",
							workingDirectory: input.workingDirectory,
							envName: input.envName,
							progressMessage: "Installing ipykernel…",
							jobId: "job-setup-1",
						});
						return new Promise((resolve) => {
							finishSetup = () =>
								resolve({
									status: "ready",
									workingDirectory: "/projects",
									envName: "projects",
								});
						});
					},
				},
			},
			"/projects",
		);

		await vi.waitFor(
			() =>
				expect(host.calls.inspect).toEqual([
					{ notebookId: NOTEBOOK_ID, workingDirectory: "/projects" },
				]),
			WAIT,
		);
		await vi.waitFor(
			() =>
				expect(host.calls.setup).toEqual([
					{
						notebookId: NOTEBOOK_ID,
						workingDirectory: "/projects",
						action: "create-default",
						envName: "projects",
						channels: ["defaults"],
					},
				]),
			WAIT,
		);
		const mountedFrame = frame();
		expect(mountedFrame).not.toBeNull();
		const mask = page.getByTestId("notebook-env-setup-mask");
		await expect.element(mask).toBeVisible();
		await expect.element(mask.getByText("Installing ipykernel…")).toBeVisible();
		await expect.element(mask.getByText("Environment: projects")).toBeVisible();
		expect(mountedFrame?.classList.contains("invisible")).toBe(true);

		finishSetup();
		await vi.waitFor(
			() => expect(document.querySelector('[data-qa-id="notebook-env-setup-mask"]')).toBeNull(),
			WAIT,
		);
		await vi.waitFor(
			() => expect(document.querySelector('[data-qa-id="notebook-env-handover"]')).toBeNull(),
			WAIT,
		);
		await expect.element(page.getByTestId("notebook-frame")).toBeVisible();
		expect(frame()).toBe(mountedFrame);
	});

	it("asks before creating a workspace's first conda environment when automatic environment.yml creation is off", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", DESKTOP_ORIGIN);
		const host = await renderPane(
			notebookPane("pane_a", { notebookId: NOTEBOOK_ID }),
			{
				settings: { autoCreateEnvironmentFile: false, trustNewNotebooks: false },
				notebooks: {
					inspectEnvironment: () => ({
						status: "needs-create-default",
						workingDirectory: "/projects",
						envName: "projects",
						channels: ["defaults"],
						dependencies: ["ipykernel"],
					}),
				},
			},
			"/projects",
		);

		await expect.element(page.getByTestId("notebook-env-create")).toBeVisible();
		await vi.waitFor(
			() => expect(document.querySelector('[data-qa-id="notebook-env-setup-mask"]')).toBeNull(),
			WAIT,
		);
		await expect.element(page.getByTestId("notebook-frame")).toBeVisible();
		expect(host.calls.setup).toEqual([]);

		await page.getByTestId("notebook-env-create").click();
		await vi.waitFor(
			() =>
				expect(host.calls.setup).toEqual([
					{
						notebookId: NOTEBOOK_ID,
						workingDirectory: "/projects",
						action: "create-default",
						envName: "projects",
						channels: ["defaults"],
					},
				]),
			WAIT,
		);
	});

	it("surfaces unbuilt environment.yml handover, policy blocks, sign-in, no-channels, and coexisting notices in KD", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", DESKTOP_ORIGIN);
		const host = await renderPane(
			notebookPane("pane_a", { notebookId: NOTEBOOK_ID }),
			{
				notebooks: {
					inspectEnvironment: () => ({
						status: "needs-build-yml",
						workingDirectory: "/projects",
						ymlPath: "/projects/environment.yml",
						envName: "learn-pandas",
						channels: ["acme/main", "defaults"],
						dependencies: ["ipykernel", "pandas"],
						alternatives: ["pyproject.toml"],
					}),
					setupEnvironment: async (input) => {
						if (input.action === "build-yml") {
							return {
								status: "error",
								workingDirectory: "/projects",
								ymlPath: "/projects/environment.yml",
								envName: "learn-pandas",
								alternatives: ["pyproject.toml"],
								error:
									'POLICY_BLOCKED: pandas blocked\n[policy] {"blocked":[{"package":"pandas","version":"2.2.0","channel":"acme/main","org":"acme","policy":"CVE block","policyId":"pol-1","reason":"Vulnerability CVE-2026-0001"}]}',
							};
						}
						return { status: "ready", workingDirectory: "/projects" };
					},
				},
			},
			"/projects",
		);

		await expect
			.element(page.getByTestId("notebook-env-error-title"))
			.toHaveTextContent("Blocked by your organization's policy");
		await expect.element(page.getByText("Reason: Vulnerability CVE-2026-0001")).toBeVisible();
		await expect
			.element(page.getByTestId("notebook-env-coexisting-notice"))
			.toHaveTextContent("Using Conda (environment.yml). Also found: pyproject.toml");
		expect(
			document.querySelector('[data-qa-id="notebook-env-coexisting-notice"]')?.textContent,
		).not.toContain("taking precedence");
		expect(host.calls.setup).toEqual([
			{
				notebookId: NOTEBOOK_ID,
				workingDirectory: "/projects",
				action: "build-yml",
				envName: "learn-pandas",
				channels: ["acme/main", "defaults"],
			},
		]);

		await host.setEnvHandover(NOTEBOOK_ID, {
			status: "error",
			workingDirectory: "/projects",
			ymlPath: "/projects/environment.yml",
			error:
				'NOT_SIGNED_IN: Sign in required\n[policy] {"refused":{"org":"acme","channel":"acme/main"}}',
		});
		await expect.element(page.getByTestId("notebook-env-anaconda-signin")).toBeVisible();
		await page.getByTestId("notebook-env-anaconda-signin").click();
		await vi.waitFor(() => expect(host.anacondaSignIns).toHaveLength(1), WAIT);

		await host.setEnvHandover(NOTEBOOK_ID, {
			status: "running",
			workingDirectory: "/projects",
			progressMessage: "Solving environment…",
			jobId: "job-7",
		});
		await page.getByTestId("notebook-env-cancel").click();
		await vi.waitFor(
			() =>
				expect(host.calls.cancelHandover).toEqual([{ notebookId: NOTEBOOK_ID, jobId: "job-7" }]),
			WAIT,
		);

		await host.setEnvHandover(NOTEBOOK_ID, {
			status: "needs-channel",
			workingDirectory: "/projects",
			envName: "projects",
			channels: [],
		});
		await page.getByTestId("notebook-env-use-defaults").click();
		await vi.waitFor(
			() =>
				expect(host.calls.addDefaultChannel).toEqual([
					{ notebookId: NOTEBOOK_ID, workingDirectory: "/projects", channel: "defaults" },
				]),
			WAIT,
		);
	});

	it("pushes the window's appearance into the framed notebook", async () => {
		vi.stubEnv("VITE_NTERACT_ORIGIN", "https://notebook.test");
		document.documentElement.style.setProperty("--pane-surface", "#181818");
		document.documentElement.style.setProperty("--foreground", "#fafafa");
		try {
			const host = await renderPane(notebookPane("pane_a", { notebookId: NOTEBOOK_ID }), {
				mode: "dark",
			});
			await expect.element(page.getByTestId("notebook-frame")).toBeVisible();
			const frameWindow = frame()!.contentWindow!;
			const postMessage = vi.spyOn(frameWindow, "postMessage").mockImplementation(() => undefined);
			window.dispatchEvent(
				new MessageEvent("message", {
					origin: "https://notebook.test",
					source: frameWindow,
					data: { type: NOTEBOOK_THEME_READY_MESSAGE_TYPE },
				}),
			);
			await vi.waitFor(() => expect(postMessage).toHaveBeenCalled(), WAIT);
			expect(postMessage.mock.calls.at(-1)).toEqual([
				{
					type: NOTEBOOK_THEME_MESSAGE_TYPE,
					mode: "dark",
					tokens: expect.objectContaining({ background: "rgb(24, 24, 24)" }),
				},
				"https://notebook.test",
			]);

			await host.setMode("light");
			await vi.waitFor(
				() =>
					expect(postMessage.mock.calls.at(-1)?.[0]).toMatchObject({
						type: NOTEBOOK_THEME_MESSAGE_TYPE,
						mode: "light",
					}),
				WAIT,
			);
		} finally {
			document.documentElement.style.removeProperty("--pane-surface");
			document.documentElement.style.removeProperty("--foreground");
		}
	});

	describe("closing", () => {
		const pane = notebookPane("pane_a", { notebookId: NOTEBOOK_ID });

		it("closes at once while its notebook is saved", async () => {
			const host = await renderPane(pane);

			await expect(host.canClose(pane)).resolves.toBe(true);
		});

		it("asks to save an unsaved notebook, and closes once it is saved", async () => {
			const host = await renderPane(pane);
			await host.setDirty(NOTEBOOK_ID, true);

			const closing = host.canClose(pane);
			await expect.element(page.getByTestId("chat-pane-close-dialog")).toBeVisible();
			await page.getByTestId("chat-pane-close-save").click();

			await expect(closing).resolves.toBe(true);
			expect(host.calls.save).toEqual([{ notebookId: NOTEBOOK_ID }]);
		});

		it("keeps the pane open when saving fails or is cancelled, until discarded", async () => {
			let result: { outcome: "failed" | "cancelled"; reason?: string } = {
				outcome: "failed",
				reason: "Disk full.",
			};
			const host = await renderPane(pane, { notebooks: { save: () => result } });
			await host.setDirty(NOTEBOOK_ID, true);

			const closing = host.canClose(pane);
			await page.getByTestId("chat-pane-close-save").click();
			await expect
				.element(page.getByTestId("chat-pane-close-error").getByText("Disk full."))
				.toBeVisible();
			result = { outcome: "cancelled" };
			await page.getByTestId("chat-pane-close-save").click();
			await vi.waitFor(() => expect(host.calls.save).toHaveLength(2), WAIT);
			await expect.element(page.getByTestId("chat-pane-close-dialog")).toBeVisible();
			await page.getByTestId("chat-pane-close-discard").click();

			await expect(closing).resolves.toBe(true);
		});

		it("stays open when the person cancels", async () => {
			const host = await renderPane(pane);
			await host.setDirty(NOTEBOOK_ID, true);

			const closing = host.canClose(pane);
			await page.getByTestId("chat-pane-close-cancel").click();

			await expect(closing).resolves.toBe(false);
		});
	});
});
