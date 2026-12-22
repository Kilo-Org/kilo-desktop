import { SettingsTarget } from "@kilo-desktop/ui/components/settings-page-header";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { Switch } from "@kilo-desktop/ui/components/switch";

import { diagnosticsVisibility, useDiagnosticsVisible } from "./visibility";

/** Row in Settings → Developer → Tools opting into showing Diagnostics in the right sidebar. */
export function DiagnosticsToolRow() {
	const visible = useDiagnosticsVisible();

	return (
		<SettingsTarget setting="kilo.developer/diagnostics" data-qa-id="diagnostics-tool-row">
			<SummaryCard.Row>
				<SummaryCard.Content>
					<SummaryCard.Title>
						<label htmlFor="diagnostics-visible">Diagnostics</label>
					</SummaryCard.Title>
					<SummaryCard.Description className="line-clamp-none">
						Inspect the kernel, plugins, daemons, flags, identity, and domain model.
					</SummaryCard.Description>
				</SummaryCard.Content>
				<SummaryCard.Actions>
					<Switch
						id="diagnostics-visible"
						data-qa-id="diagnostics-visible-toggle"
						checked={visible}
						onCheckedChange={(checked) => diagnosticsVisibility.set(checked)}
					/>
				</SummaryCard.Actions>
			</SummaryCard.Row>
		</SettingsTarget>
	);
}
