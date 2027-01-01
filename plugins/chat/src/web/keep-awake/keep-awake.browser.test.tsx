import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { definePlugin, KernelDialogs, type DomainObjectMethods } from "@kilo-desktop/kernel";
import { KernelProvider, RenderContribution, useExtensions } from "@kilo-desktop/kernel/web";
import {
	Setting,
	SettingsSection,
	type SettingsSectionImplementation,
} from "@kilo-desktop/plugin-shell/contracts";
import { WorkSessionListAction } from "@kilo-desktop/plugin-work-sessions/contracts";

import { CHAT_COMMANDS, KeepAwake } from "../../contracts";
import { activateKeepAwake } from "../../main/keep-awake";
import { chatSummary } from "../../test/fake-core";
import { renderInKernel } from "../../test/kernel-harness";
import { chatWebEntry } from "../index";

const selectComponent = (implementation: SettingsSectionImplementation) => implementation.component;

function KeepAwakeSection() {
	const section = useExtensions(SettingsSection).find(
		(entry) => entry.key === "kilo.chat/keep-awake",
	);
	return section ? <RenderContribution contribution={section} select={selectComponent} /> : null;
}

let dispose: (() => Promise<void>) | undefined;

afterEach(async () => {
	cleanup();
	await dispose?.();
	dispose = undefined;
});

async function boot(available = true) {
	const message = vi.fn<DomainObjectMethods<typeof KernelDialogs>["message"]>(async () => ({
		response: 0,
	}));
	const acquire = vi.fn(() => () => {});
	const pair = await renderInKernel(<KeepAwakeSection />, {
		chatWeb: chatWebEntry,
		chatMain: definePlugin({ register: activateKeepAwake }),
		...(available ? { sleepInhibitor: { acquire } } : {}),
	});
	dispose = async () => {
		await pair.renderer.deactivate();
		await pair.main.stop();
	};
	pair.main.kernelSdk.domainObjects.provide(KernelDialogs, () => ({
		initialState: {},
		methods: {
			open: () => ({ paths: [] }),
			save: () => ({ path: null }),
			message: (input) => message(input),
		},
	}));
	await pair.main.flush();
	return {
		...pair,
		message,
		acquire,
		keepAwake: pair.main.kernelSdk.domainObjects.get(KeepAwake)!,
		async openSecondary() {
			const secondary = await pair.openWindow("secondary", { role: "secondary", params: {} });
			const stopBoth = dispose;
			dispose = async () => {
				await secondary.deactivate();
				await stopBoth?.();
			};
			return secondary;
		},
	};
}

it("offers first-use confirmation to keyboard and palette users without enabling on cancel", async () => {
	const { renderer, message, keepAwake } = await boot();
	const toggle = page.getByRole("switch", { name: "Prevent idle sleep" });
	await expect.element(toggle).not.toBeChecked();
	await expect.element(toggle).toHaveAccessibleDescription(/your screen can still lock/i);
	await expect.element(page.getByRole("status")).toHaveTextContent("Off");
	expect(renderer.extensions.list(SettingsSection)).toContainEqual(
		expect.objectContaining({
			key: "kilo.chat/keep-awake",
			metadata: expect.objectContaining({ title: "Keep Awake", category: "kilo.shell/general" }),
		}),
	);
	expect(renderer.extensions.list(WorkSessionListAction).map((entry) => entry.key)).not.toContain(
		"kilo.chat/keep-awake",
	);
	await renderer.commands.execute(CHAT_COMMANDS.toggleKeepAwake);
	expect(message).toHaveBeenCalledOnce();
	expect(message).toHaveBeenLastCalledWith(
		expect.objectContaining({
			defaultId: 0,
			cancelId: 0,
			detail: expect.stringMatching(/files, networks and available credentials while locked/i),
		}),
	);
	expect(keepAwake.getState()).toMatchObject({ enabled: false, confirmed: false });

	await userEvent.tab();
	await expect.element(toggle).toHaveFocus();
	await userEvent.keyboard(" ");
	await vi.waitFor(() => expect(message).toHaveBeenCalledTimes(2));
	await expect.element(toggle).not.toBeChecked();
	expect(keepAwake.getState()).toMatchObject({ enabled: false, confirmed: false });
});

it("shows armed, active and degraded status across windows and remembers acknowledgement", async () => {
	const { view, openSecondary, message, acquire, core, keepAwake } = await boot();
	const secondary = await openSecondary();
	const otherView = render(
		<KernelProvider kernel={secondary}>
			<KeepAwakeSection />
		</KernelProvider>,
	);
	const settings = page.elementLocator(view.container);
	const otherSettings = page.elementLocator(otherView.container);
	const toggle = settings.getByRole("switch");
	const otherToggle = otherSettings.getByRole("switch");
	await expect.element(otherToggle).not.toBeChecked();
	message.mockResolvedValueOnce({ response: 1 });
	await toggle.click();
	await expect.element(otherToggle).toBeChecked();
	await expect.element(settings.getByRole("status")).toHaveTextContent("On, waiting for work");
	expect(keepAwake.getState().confirmed).toBe(true);

	const idle = chatSummary("chat");
	const busy = { ...idle, activity: { ...idle.activity, status: "busy" as const } };
	const chats = core.chats();
	chats.setState({ ...chats.state, connected: true });
	core.updateChat(busy);
	await expect
		.element(settings.getByRole("status"))
		.toHaveTextContent("Active, preventing idle sleep");
	await expect
		.element(otherSettings.getByRole("alert"))
		.toHaveTextContent("Could not check all scheduled wakeups. Running chats are still protected.");
	await expect
		.element(otherSettings.getByRole("status"))
		.toHaveTextContent("Active, preventing idle sleep");

	core.updateChat(idle);
	acquire.mockImplementationOnce(() => {
		throw new Error("Native Keep Awake unavailable");
	});
	core.updateChat(busy);
	await expect
		.element(otherSettings.getByRole("status"))
		.toHaveTextContent("On, not preventing idle sleep");
	await expect
		.element(otherSettings.getByRole("alert"))
		.toHaveTextContent("Could not prevent idle sleep. Turn Keep Awake off and on to retry.");
	await expect.element(otherToggle).toBeChecked();

	await secondary.commands.execute(CHAT_COMMANDS.toggleKeepAwake);
	await expect.element(toggle).not.toBeChecked();
	await expect.element(otherToggle).not.toBeChecked();
	await otherToggle.click();
	await expect.element(toggle).toBeChecked();
	expect(message).toHaveBeenCalledOnce();
});

it("keeps Keep Awake off when another window turns it on and off during a pending confirmation", async () => {
	const { renderer, openSecondary, main, message, keepAwake } = await boot();
	const secondary = await openSecondary();
	const toggle = page.getByRole("switch");
	await expect.element(toggle).not.toBeChecked();

	let confirmFirst!: (choice: { response: number }) => void;
	const firstDialog = new Promise<{ response: number }>((resolve) => (confirmFirst = resolve));
	message.mockImplementationOnce(() => firstDialog).mockResolvedValueOnce({ response: 1 });
	const pendingToggle = renderer.commands.execute(CHAT_COMMANDS.toggleKeepAwake);
	try {
		await vi.waitFor(() => expect(message).toHaveBeenCalledOnce());
		await secondary.commands.execute(CHAT_COMMANDS.toggleKeepAwake);
		await expect.element(toggle).toBeChecked();
		await secondary.commands.execute(CHAT_COMMANDS.toggleKeepAwake);
		await expect.element(toggle).not.toBeChecked();
	} finally {
		confirmFirst({ response: 1 });
		await pendingToggle;
	}
	await main.flush();
	expect(keepAwake.getState()).toMatchObject({ enabled: false, confirmed: true });
	await expect.element(toggle).not.toBeChecked();

	await renderer.commands.execute(CHAT_COMMANDS.toggleKeepAwake);
	await expect.element(toggle).toBeChecked();
	expect(message).toHaveBeenCalledTimes(2);
});

it("does not expose the settings page, search result or command when the host cannot prevent sleep", async () => {
	const { renderer, message } = await boot(false);
	await expect.element(page.getByRole("switch")).not.toBeInTheDocument();
	expect(renderer.extensions.list(SettingsSection).map((entry) => entry.key)).not.toContain(
		"kilo.chat/keep-awake",
	);
	expect(renderer.extensions.list(Setting).map((entry) => entry.key)).not.toContain(
		"kilo.chat/prevent-idle-sleep",
	);
	expect(renderer.commands.list().map((command) => command.key)).not.toContain(
		CHAT_COMMANDS.toggleKeepAwake,
	);
	await expect(renderer.commands.execute(CHAT_COMMANDS.toggleKeepAwake)).rejects.toMatchObject({
		code: "NOT_FOUND",
	});
	expect(message).not.toHaveBeenCalled();
});
