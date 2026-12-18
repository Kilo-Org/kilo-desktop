import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import {
	KernelError,
	KernelOs,
	type UserPluginRecord,
	type UserPluginsState,
} from "@kilo-desktop/kernel";
import type { UserPluginsHost } from "@kilo-desktop/kernel/main";

import { renderShell, type GuestPlugin } from "../../testing";

const USER_PLUGINS_FLAG = "user-plugins";

function plugin(overrides: Partial<UserPluginRecord> = {}): UserPluginRecord {
	return {
		folder: "hello",
		id: "acme.hello",
		displayName: "Hello",
		version: "0.1.0",
		hash: "abc123",
		status: "ready",
		approved: false,
		loaded: false,
		...overrides,
	};
}

/** A host whose approvals and toggles change its state the way the desktop host's do. */
function fakeUserPlugins(initial: Partial<UserPluginsState> = {}) {
	let state: UserPluginsState = {
		enabled: true,
		directory: "/Users/me/Library/Application Support/Kilo Desktop/user-plugins",
		plugins: [],
		restartNeeded: false,
		...initial,
	};
	const listeners = new Set<() => void>();
	const update = (next: Partial<UserPluginsState>) => {
		state = { ...state, ...next };
		for (const listener of listeners) listener();
	};
	const host = {
		state: () => state,
		onChange: (listener: () => void) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		setEnabled: vi.fn((enabled: boolean) => update({ enabled, restartNeeded: true })),
		approve: vi.fn(async (pluginId: string) => {
			update({
				restartNeeded: true,
				plugins: state.plugins.map((record) =>
					record.id === pluginId ? { ...record, approved: true } : record,
				),
			});
			return true;
		}),
		revoke: vi.fn(),
		refresh: vi.fn(async () => {}),
		importArchive: vi.fn(async () => ({
			imported: true,
			pluginId: "acme.zipped",
			displayName: "Zipped",
		})),
	} satisfies UserPluginsHost;
	return host;
}

async function openUserPlugins(
	userPlugins: UserPluginsHost,
	options: { relaunch?: () => void; guests?: readonly GuestPlugin[]; withoutOs?: boolean } = {},
) {
	const showItemInFolder = vi.fn();
	await renderShell(options.guests ?? [], {
		desktop: true,
		flags: { [USER_PLUGINS_FLAG]: true },
		userPlugins,
		...(options.relaunch ? { relaunch: options.relaunch } : {}),
		beforeRender: (main) => {
			if (options.withoutOs) return;
			main.kernelSdk.domainObjects.provide(KernelOs, () => ({
				initialState: {},
				methods: {
					openExternal: () => true,
					showItemInFolder: ({ path }) => showItemInFolder(path),
					showLogs: () => ({ revealed: true }),
					logFilePath: () => "/logs/main.log",
				},
			}));
		},
	});
	window.location.hash = "#/settings/user-plugins";
	return { showItemInFolder };
}

describe("User plugins settings", () => {
	it("warns that user plugins run with the app's access, and turns them on", async () => {
		const host = fakeUserPlugins({ enabled: false });
		await openUserPlugins(host);
		await expect
			.element(
				page.getByTestId("user-plugins-warning").getByText("Only use plugins you wrote or trust!"),
			)
			.toBeInTheDocument();

		await page.getByTestId("user-plugins-enabled").click();

		expect(host.setEnabled).toHaveBeenCalledWith(true);
		await expect.element(page.getByTestId("user-plugins-restart")).toBeVisible();
		await expect.element(page.getByTestId("user-plugins-warning")).not.toBeVisible();
	});

	it("approves a plugin through the host and offers a restart", async () => {
		const host = fakeUserPlugins({ plugins: [plugin()] });
		const relaunch = vi.fn();
		await openUserPlugins(host, { relaunch });
		const row = page.getByTestId("user-plugin-hello");
		await expect.element(row.getByTestId("user-plugin-status")).not.toBeInTheDocument();

		await expect
			.element(row.getByTestId("user-plugin-allowed"))
			.toHaveAttribute("aria-checked", "false");
		await row.getByTestId("user-plugin-allowed").click();

		expect(host.approve).toHaveBeenCalledWith("acme.hello", "abc123");
		await expect
			.element(row.getByTestId("user-plugin-status"))
			.toHaveTextContent("Starts after restart");
		await page.getByTestId("user-plugins-restart-button").click();
		expect(relaunch).toHaveBeenCalledWith({ safeMode: false });
	});

	it("shows why a plugin can't load, and can't be allowed", async () => {
		await openUserPlugins(
			fakeUserPlugins({
				plugins: [
					plugin({
						status: "invalid",
						message: "Needs plugin API ^2.0; this app offers 1.0.0.",
					}),
				],
			}),
		);
		const row = page.getByTestId("user-plugin-hello");

		await expect
			.element(row.getByTestId("user-plugin-message"))
			.toHaveTextContent("Needs plugin API ^2.0; this app offers 1.0.0.");
		await expect.element(row.getByTestId("user-plugin-status")).toHaveTextContent("Can't load");
		await expect.element(row.getByTestId("user-plugin-allowed")).toBeDisabled();
	});

	it("withdraws a running plugin's permission", async () => {
		const host = fakeUserPlugins({ plugins: [plugin({ approved: true, loaded: true })] });
		await openUserPlugins(host);
		const row = page.getByTestId("user-plugin-hello");

		await expect
			.element(row.getByTestId("user-plugin-allowed"))
			.toHaveAttribute("aria-checked", "true");
		await row.getByTestId("user-plugin-allowed").click();

		expect(host.revoke).toHaveBeenCalledWith("acme.hello");
	});

	it("explains a failed approval", async () => {
		const host = fakeUserPlugins({ plugins: [plugin()] });
		host.approve.mockRejectedValueOnce(
			new KernelError("CONFLICT", "The plugin's files changed. Refresh and review it again."),
		);
		await openUserPlugins(host);

		await page.getByTestId("user-plugin-hello").getByTestId("user-plugin-allowed").click();

		await expect.element(page.getByText(/files changed/)).toBeVisible();
	});

	it("reveals the plugins folder and rescans it", async () => {
		const host = fakeUserPlugins({ plugins: [plugin()] });
		const { showItemInFolder } = await openUserPlugins(host);

		await page.getByTestId("user-plugins-reveal").click();
		await page.getByTestId("user-plugins-refresh").click();

		expect(showItemInFolder.mock.calls).toEqual([[host.state().directory]]);
		expect(host.refresh).toHaveBeenCalled();
	});

	it("can't reveal the plugins folder where the host can't show files", async () => {
		await openUserPlugins(fakeUserPlugins({ plugins: [plugin()] }), { withoutOs: true });

		await expect.element(page.getByTestId("user-plugins-reveal")).toBeDisabled();
	});

	it("says there are no plugins yet", async () => {
		await openUserPlugins(fakeUserPlugins());

		await expect.element(page.getByTestId("user-plugins-empty")).toBeVisible();
	});
	it("says a loaded plugin failed to start, with the kernel's reason", async () => {
		const crashing: GuestPlugin = {
			manifest: {
				manifestVersion: 1,
				id: "acme.hello",
				displayName: "Hello",
				version: "0.1.0",
			},
			main: {
				register() {
					throw new Error("Nope.");
				},
			},
		};
		await openUserPlugins(
			fakeUserPlugins({ plugins: [plugin({ approved: true, loaded: true })] }),
			{ guests: [crashing] },
		);
		const row = page.getByTestId("user-plugin-hello");

		await expect
			.element(row.getByTestId("user-plugin-status"))
			.toHaveTextContent("Failed to start");
		await expect.element(row.getByTestId("user-plugin-message")).toBeInTheDocument();
	});
	it("says a plugin failed to start in this window, though main started it", async () => {
		const crashingInWindow: GuestPlugin = {
			manifest: {
				manifestVersion: 1,
				id: "acme.hello",
				displayName: "Hello",
				version: "0.1.0",
				web: "web.js",
			},
			web: {
				register() {
					throw new Error("Window boom.");
				},
			},
		};
		await openUserPlugins(
			fakeUserPlugins({ plugins: [plugin({ approved: true, loaded: true })] }),
			{ guests: [crashingInWindow] },
		);
		const row = page.getByTestId("user-plugin-hello");

		await expect
			.element(row.getByTestId("user-plugin-status"))
			.toHaveTextContent("Failed to start");
		await expect
			.element(row.getByTestId("user-plugin-message"))
			.toHaveTextContent("Activation failed: Window boom.");
	});
	it("passes on the host's hint about a plugin's node_modules folder", async () => {
		await openUserPlugins(
			fakeUserPlugins({
				plugins: [
					plugin({
						hint: "Its node_modules folder isn't loaded. Bundle its dependencies into its JavaScript.",
					}),
				],
			}),
		);

		await expect
			.element(page.getByTestId("user-plugin-hello").getByTestId("user-plugin-hint"))
			.toHaveTextContent(
				"Its node_modules folder isn't loaded. Bundle its dependencies into its JavaScript.",
			);
	});
	it("imports a plugin from a zip through the host", async () => {
		const host = fakeUserPlugins();
		await openUserPlugins(host);

		await page.getByTestId("user-plugins-import").click();

		expect(host.importArchive).toHaveBeenCalled();
		await expect.element(page.getByText("Imported Zipped")).toBeInTheDocument();
	});

	it("explains why an archive couldn't be imported", async () => {
		const host = fakeUserPlugins();
		host.importArchive.mockRejectedValueOnce(
			new KernelError("VALIDATION", "The archive has no plugin.json at its top."),
		);
		await openUserPlugins(host);

		await page.getByTestId("user-plugins-import").click();

		await expect
			.element(page.getByTestId("user-plugins-error"))
			.toHaveTextContent("The archive has no plugin.json at its top.");
	});
	it("shows the plugins folder on one line, keeping its name and the full path", async () => {
		const host = fakeUserPlugins();
		await openUserPlugins(host);
		const path = page.getByTestId("user-plugins-directory");

		await expect.element(path).toHaveAttribute("title", host.state().directory);
		await expect
			.element(path.getByText(host.state().directory, { exact: true }))
			.toBeInTheDocument();
		await expect.element(path.getByText("/user-plugins", { exact: true })).toBeVisible();
		const lineHeight = Number.parseFloat(getComputedStyle(path.element()).lineHeight);
		expect(path.element().getBoundingClientRect().height).toBeLessThan(lineHeight * 1.5);
	});
});
