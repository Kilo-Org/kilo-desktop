import { CoffeeIcon, TriangleAlertIcon } from "lucide-react";

import { KernelDialogs, type DomainObjectState, type PluginSdk } from "@kilo-desktop/kernel";
import { useDomainObjectState, useKernel } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";

import { CHAT_COMMANDS, KeepAwake } from "../../contracts";

const selectState = (state: DomainObjectState<typeof KeepAwake>) => state;

export function createToggleKeepAwake(sdk: PluginSdk) {
	let changing = false;
	return async () => {
		const keepAwake = sdk.domainObjects.get(KeepAwake);
		const state = keepAwake?.getState();
		if (!keepAwake || !state?.available || changing) return;

		changing = true;
		try {
			const enabled = !state.enabled;
			const expectedRevision = state.enabledRevision;
			if (enabled && !state.confirmed) {
				const dialogs = sdk.domainObjects.get(KernelDialogs);
				const choice = await dialogs?.methods.message({
					type: "warning",
					message: "Turn on Keep Awake?",
					detail:
						"For this app launch, Kilo can prevent idle system sleep during chat work or while a scheduled wakeup is pending. Your display can still sleep and your screen can still lock. Agents may continue using files, networks and available credentials while locked.",
					buttons: ["Cancel", "Turn On"],
					defaultId: 0,
					cancelId: 0,
				});
				if (!choice) {
					toast.error("Could not open the Keep Awake confirmation. Try again.");
					return;
				}
				if (choice.response !== 1) return;
				await keepAwake.methods.setEnabled({ enabled, confirmed: true, expectedRevision });
			} else {
				await keepAwake.methods.setEnabled({ enabled, expectedRevision });
			}
		} catch (error) {
			sdk.logger.warn("Could not change Keep Awake", error);
			toast.error("Could not change Keep Awake. Try again.");
		} finally {
			changing = false;
		}
	};
}

export function KeepAwakeToggle() {
	const kernel = useKernel();
	const state = useDomainObjectState(KeepAwake, selectState);
	if (!state?.available) return null;

	const status = state.active ? "active" : state.enabled ? "armed" : "off";
	const summary = state.active
		? "Keep Awake is active. Preventing idle system sleep."
		: !state.enabled
			? "Keep Awake is off."
			: state.error
				? "Keep Awake is on, but not preventing idle system sleep."
				: "Keep Awake is on. Waiting for chat work or a scheduled wakeup.";
	const description = state.error ? `${summary} ${state.error}` : summary;
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label="Keep Awake"
						aria-pressed={state.enabled}
						aria-description={description}
						data-qa-id="session-list-keep-awake"
						data-keep-awake-state={status}
						className="text-muted-foreground aria-pressed:bg-state-selected aria-pressed:text-sidebar-foreground aria-pressed:hover:bg-state-selected relative shrink-0 rounded-md"
						onClick={() =>
							void kernel.commands.execute(CHAT_COMMANDS.toggleKeepAwake).catch(() => {
								toast.error("Keep Awake is unavailable.");
							})
						}
					/>
				}
			>
				<CoffeeIcon aria-hidden="true" />
				{state.active && (
					<span
						aria-hidden="true"
						className="bg-success absolute right-0.5 bottom-0.5 size-1.5 rounded-full"
					/>
				)}
				{state.error && (
					<TriangleAlertIcon
						aria-hidden="true"
						className="text-warning absolute top-0.5 right-0.5 size-2.5"
					/>
				)}
			</TooltipTrigger>
			<TooltipContent side="bottom">{description}</TooltipContent>
		</Tooltip>
	);
}
