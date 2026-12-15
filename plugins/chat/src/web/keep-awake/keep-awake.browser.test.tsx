import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { definePlugin, KernelDialogs, type DomainObjectMethods } from "@kilo-desktop/kernel";
import { KernelProvider, RenderContribution, useExtensions } from "@kilo-desktop/kernel/web";
import { WorkSessionListAction } from "@kilo-desktop/plugin-work-sessions/contracts";
import { TooltipProvider } from "@kilo-desktop/ui/components/tooltip";

import { CHAT_COMMANDS, KeepAwake } from "../../contracts";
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
	const setEnabled =
		vi.fn<(input: Parameters<DomainObjectMethods<typeof KeepAwake>["setEnabled"]>[0]) => void>();
	let setActivity = (_active: boolean, _error?: string) => {};
	const pair = await renderInKernel(<SessionListActions />, {
		chatWeb: chatWebEntry,
		chatMain: definePlugin({
			register(sdk) {
				sdk.context.set("keepAwakeAvailable", available);
				const handle = sdk.domainObjects.provide(KeepAwake, () => ({
					initialState: { available, enabled: false, active: false, confirmed: false },
					methods: {
						setEnabled(input) {
							setEnabled(input);
							handle.setState({
								...handle.state,
								enabled: input.enabled,
								confirmed: handle.state.confirmed || input.confirmed === true,
							});
						},
					},
				}));
				setActivity = (active, error) => handle.setState({ ...handle.state, active, error });
			},
		}),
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
	return { ...pair, message, setEnabled, setActivity };
}

it("offers first-use confirmation to keyboard and palette users without enabling on cancel", async () => {
	const { renderer, message, setEnabled } = await boot();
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
	expect(setEnabled).not.toHaveBeenCalled();

	await userEvent.tab();
	await expect.element(toggle).toHaveFocus();
	await userEvent.keyboard("{Enter}");
	await vi.waitFor(() => expect(message).toHaveBeenCalledTimes(2));
	await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
	expect(setEnabled).not.toHaveBeenCalled();
});

it("shows armed, active and degraded status across windows and remembers acknowledgement", async () => {
	const { view, openWindow, message, setEnabled, setActivity } = await boot();
	const secondary = await openWindow("secondary", { role: "secondary", params: {} });
	const stopBoth = dispose;
	dispose = async () => {
		await secondary.deactivate();
		await stopBoth?.();
	};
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
	expect(setEnabled).toHaveBeenCalledExactlyOnceWith({ enabled: true, confirmed: true });

	setActivity(true);
	await expect.element(toggle).toHaveAccessibleDescription(/preventing idle system sleep/i);
	await expect.element(otherToggle).toHaveAccessibleDescription(/preventing idle system sleep/i);

	const error = "Turn Keep Awake off and back on to retry.";
	setActivity(false, error);
	await expect
		.element(otherToggle)
		.toHaveAccessibleDescription(/not preventing idle system sleep/i);
	await expect.element(otherToggle).toHaveAccessibleDescription(new RegExp(error));
	await expect.element(otherToggle).toHaveAttribute("aria-pressed", "true");
	setActivity(false);

	await secondary.commands.execute(CHAT_COMMANDS.toggleKeepAwake);
	await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
	await expect.element(otherToggle).toHaveAttribute("aria-pressed", "false");
	await otherToggle.click();
	await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
	expect(message).toHaveBeenCalledOnce();
	expect(setEnabled).toHaveBeenLastCalledWith({ enabled: true });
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
