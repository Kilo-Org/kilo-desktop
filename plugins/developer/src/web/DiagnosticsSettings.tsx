import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";
import { SUMMARY_CARD_SURFACE, SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { Switch } from "@kilo-desktop/ui/components/switch";

import { diagnosticsVisibility, useDiagnosticsVisible } from "./visibility";

/** Settings → Developer → Diagnostics: opts into showing the Diagnostics icon in the right sidebar. */
export function DiagnosticsSettings() {
	const visible = useDiagnosticsVisible();

	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="diagnostics-settings">
			<SettingsPageHeader />
			<div className={SUMMARY_CARD_SURFACE}>
				<SummaryCard.Row>
					<SummaryCard.Content>
						<SummaryCard.Title>
							<label htmlFor="diagnostics-visible">Show Diagnostics in right sidebar</label>
						</SummaryCard.Title>
						<SummaryCard.Description className="line-clamp-none">
							Adds the Diagnostics icon to the right sidebar rail so you can inspect the kernel,
							plugins, daemons, flags, identity, and domain model beside your work.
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
			</div>
		</div>
	);
}
