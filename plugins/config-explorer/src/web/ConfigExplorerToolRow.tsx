import { SettingsTarget } from "@kilo-desktop/ui/components/settings-page-header";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { Switch } from "@kilo-desktop/ui/components/switch";

import { configExplorerVisibility, useConfigExplorerVisible } from "./visibility";

/** Row in Settings → Developer → Tools opting into showing Config Explorer in the right sidebar. */
export function ConfigExplorerToolRow() {
	const visible = useConfigExplorerVisible();

	return (
		<SettingsTarget
			setting="kilo.config-explorer/config-explorer"
			data-qa-id="config-explorer-tool-row"
		>
			<SummaryCard.Row>
				<SummaryCard.Content>
					<SummaryCard.Title>
						<label htmlFor="config-explorer-visible">Config Explorer</label>
					</SummaryCard.Title>
					<SummaryCard.Description className="line-clamp-none">
						Inspect Kilo&apos;s configuration layers, permission provenance, and live rule traces.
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
		</SettingsTarget>
	);
}
