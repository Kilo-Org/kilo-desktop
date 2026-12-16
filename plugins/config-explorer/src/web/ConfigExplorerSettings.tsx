import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";
import { SUMMARY_CARD_SURFACE, SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { Switch } from "@kilo-desktop/ui/components/switch";

import { configExplorerVisibility, useConfigExplorerVisible } from "./visibility";

/** Settings → Developer → Config Explorer: opts into showing the Config Explorer icon in the right sidebar. */
export function ConfigExplorerSettings() {
	const visible = useConfigExplorerVisible();

	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="config-explorer-settings">
			<SettingsPageHeader />
			<div className={SUMMARY_CARD_SURFACE}>
				<SummaryCard.Row>
					<SummaryCard.Content>
						<SummaryCard.Title>
							<label htmlFor="config-explorer-visible">Show Config Explorer in right sidebar</label>
						</SummaryCard.Title>
						<SummaryCard.Description className="line-clamp-none">
							Adds the Config Explorer icon to the right sidebar rail so you can inspect Kilo&apos;s
							configuration layers, permission provenance, and live rule traces alongside chats.
						</SummaryCard.Description>
					</SummaryCard.Content>
					<SummaryCard.Actions>
						<Switch
							id="config-explorer-visible"
							data-qa-id="config-explorer-visible-toggle"
							checked={visible}
							onCheckedChange={(checked) => configExplorerVisibility.set(checked)}
						/>
					</SummaryCard.Actions>
				</SummaryCard.Row>
			</div>
		</div>
	);
}
