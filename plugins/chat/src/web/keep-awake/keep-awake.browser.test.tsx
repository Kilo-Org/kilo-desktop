import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { definePlugin, KernelDialogs, type DomainObjectMethods } from "@kilo-desktop/kernel";
import { KernelProvider, RenderContribution, useExtensions } from "@kilo-desktop/kernel/web";
import { WorkSessionListAction } from "@kilo-desktop/plugin-work-sessions/contracts";
import { TooltipProvider } from "@kilo-desktop/ui/components/tooltip";

import { CHAT_COMMANDS, KeepAwake } from "../../contracts";
import { activateKeepAwake } from "../../main/keep-awake";
import { chatSummary } from "../../test/fake-core";
import { renderInKernel } from "../../test/kernel-harness";
import { chatWebEntry } from "../index";

function SessionListActions() {
	const actions = useExtensions(WorkSessionListAction);
	return (
		<TooltipProvider>
			{actions.map((action) => (
				<RenderContribution key={action.key} contribution={action} />
			))}
		</TooltipProvider>
	);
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
	const pair = await renderInKernel(<SessionListActions />, {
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
	const toggle = page.getByRole("button", { name: "Keep Awake", exact: true });
	await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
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
	await userEvent.keyboard("{Enter}");
	await vi.waitFor(() => expect(message).toHaveBeenCalledTimes(2));
	await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
	expect(keepAwake.getState()).toMatchObject({ enabled: false, confirmed: false });
});

it("shows armed, active and degraded status across windows and remembers acknowledgement", async () => {
	const { view, openSecondary, message, acquire, core, keepAwake } = await boot();
	const secondary = await openSecondary();
	const otherView = render(
		<KernelProvider kernel={secondary}>
			<SessionListActions />
		</KernelProvider>,
	);
	const toggle = page.elementLocator(view.container).getByTestId("session-list-keep-awake");
	const otherToggle = page
		.elementLocator(otherView.container)
		.getByTestId("session-list-keep-awake");
	await expect.element(otherToggle).toHaveAttribute("aria-pressed", "false");
	message.mockResolvedValueOnce({ response: 1 });
	await toggle.click();
	await expect.element(otherToggle).toHaveAttribute("aria-pressed", "true");
	await expect.element(toggle).toHaveAccessibleDescription(/waiting for chat work/i);
	expect(keepAwake.getState().confirmed).toBe(true);

	const idle = chatSummary("chat");
	const busy = { ...idle, activity: { ...idle.activity, status: "busy" as const } };
	const chats = core.chats();
	chats.setState({ ...chats.state, connected: true });
	core.updateChat(busy);
	await expect.element(toggle).toHaveAccessibleDescription(/preventing idle system sleep/i);
	await expect.element(otherToggle).toHaveAccessibleDescription(/preventing idle system sleep/i);

	core.updateChat(idle);
	acquire.mockImplementationOnce(() => {
		throw new Error("Native Keep Awake unavailable");
	});
	core.updateChat(busy);
	await expect
		.element(otherToggle)
		.toHaveAccessibleDescription(/not preventing idle system sleep/i);
	await expect
		.element(otherToggle)
		.toHaveAccessibleDescription(/turn Keep Awake off and on to retry/i);
	await expect.element(otherToggle).toHaveAttribute("aria-pressed", "true");

	await secondary.commands.execute(CHAT_COMMANDS.toggleKeepAwake);
	await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
	await expect.element(otherToggle).toHaveAttribute("aria-pressed", "false");
	await otherToggle.click();
	await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
	expect(message).toHaveBeenCalledOnce();
});

it("keeps Keep Awake off when another window turns it on and off during a pending confirmation", async () => {
	const { renderer, openSecondary, main, message, keepAwake } = await boot();
	const secondary = await openSecondary();
	const toggle = page.getByTestId("session-list-keep-awake");
	await expect.element(toggle).toHaveAttribute("aria-pressed", "false");

	let confirmFirst!: (choice: { response: number }) => void;
	const firstDialog = new Promise<{ response: number }>((resolve) => (confirmFirst = resolve));
	message.mockImplementationOnce(() => firstDialog).mockResolvedValueOnce({ response: 1 });
	const pendingToggle = renderer.commands.execute(CHAT_COMMANDS.toggleKeepAwake);
	try {
		await vi.waitFor(() => expect(message).toHaveBeenCalledOnce());
		await secondary.commands.execute(CHAT_COMMANDS.toggleKeepAwake);
		await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
		await secondary.commands.execute(CHAT_COMMANDS.toggleKeepAwake);
		await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
	} finally {
		confirmFirst({ response: 1 });
		await pendingToggle;
	}
	await main.flush();
	expect(keepAwake.getState()).toMatchObject({ enabled: false, confirmed: true });
	await expect.element(toggle).toHaveAttribute("aria-pressed", "false");

	await renderer.commands.execute(CHAT_COMMANDS.toggleKeepAwake);
	await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
	expect(message).toHaveBeenCalledTimes(2);
});

it("does not expose the sidebar action or command when the host cannot prevent sleep", async () => {
	const { renderer, message } = await boot(false);
	await expect.element(page.getByTestId("session-list-keep-awake")).not.toBeInTheDocument();
	expect(renderer.commands.list().map((command) => command.key)).not.toContain(
		CHAT_COMMANDS.toggleKeepAwake,
	);
	await expect(renderer.commands.execute(CHAT_COMMANDS.toggleKeepAwake)).rejects.toMatchObject({
		code: "NOT_FOUND",
	});
	expect(message).not.toHaveBeenCalled();
});
