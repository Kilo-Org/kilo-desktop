import { useId } from "react";

import { KernelDialogs, type DomainObjectState, type PluginSdk } from "@kilo-desktop/kernel";
import { useDomainObjectState, useKernel } from "@kilo-desktop/kernel/web";
import {
	SettingsPageHeader,
	SettingsTarget,
} from "@kilo-desktop/ui/components/settings-page-header";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { SUMMARY_CARD_SURFACE, SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { Switch } from "@kilo-desktop/ui/components/switch";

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

export function KeepAwakeSettings() {
	const kernel = useKernel();
	const state = useDomainObjectState(KeepAwake, selectState);
	const switchId = useId();
	const descriptionId = `${switchId}-description`;
	const statusId = `${switchId}-status`;
	if (!state?.available) return null;

	const status = state.active
		? "Active, preventing idle sleep"
		: !state.enabled
			? "Off"
			: state.error
				? "On, not preventing idle sleep"
				: "On, waiting for work";
	return (
		<div className="flex min-w-0 flex-col gap-4">
			<SettingsPageHeader />
			<SettingsTarget setting="kilo.chat/prevent-idle-sleep" className={SUMMARY_CARD_SURFACE}>
				<SummaryCard.Row>
					<SummaryCard.Content>
						<SummaryCard.Title>
							<label htmlFor={switchId}>Prevent idle sleep</label>
						</SummaryCard.Title>
						<SummaryCard.Description id={descriptionId} className="line-clamp-none">
							Keeps your system awake during agent work or while a one-shot wakeup is pending. Your
							display can still sleep and your screen can still lock. Resets to Off each time you
							launch Kilo.
						</SummaryCard.Description>
						<p id={statusId} role="status" className="mt-1 text-xs" data-qa-id="keep-awake-status">
							{status}
						</p>
						{state.error ? (
							<p role="alert" className="text-warning mt-1 text-xs">
								{state.error}
							</p>
						) : null}
					</SummaryCard.Content>
					<SummaryCard.Actions>
						<Switch
							id={switchId}
							checked={state.enabled}
							aria-describedby={`${descriptionId} ${statusId}`}
							data-qa-id="keep-awake-switch"
							onCheckedChange={() => {
								void kernel.commands.execute(CHAT_COMMANDS.toggleKeepAwake).catch(() => {
									toast.error("Keep Awake is unavailable.");
								});
							}}
						/>
					</SummaryCard.Actions>
				</SummaryCard.Row>
			</SettingsTarget>
		</div>
	);
}
