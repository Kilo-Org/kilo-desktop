import { RenderContribution, useExtensions } from "@kilo-desktop/kernel/web";
import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";
import { SUMMARY_CARD_SURFACE } from "@kilo-desktop/ui/components/summary-card";

import { DeveloperToolRow } from "../contracts";

/**
 * Settings → Developer → Tools: renders each contribution to
 * `kilo.developer/tool-row` in priority order inside one card. Each row sits
 * in its own wrapper because `SummaryCard.Row` sets `border-0`, which would
 * otherwise cancel the card's `divide-y` separators.
 */
export function DeveloperToolsSettings() {
	const rows = useExtensions(DeveloperToolRow);

	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="developer-tools-settings">
			<SettingsPageHeader />
			<section className={SUMMARY_CARD_SURFACE} data-qa-id="developer-tools-rows">
				{rows.map((row) => (
					<div key={row.key} className="empty:hidden">
						<RenderContribution contribution={row} />
					</div>
				))}
			</section>
		</div>
	);
}
