import { SettingsTarget } from "@kilo-desktop/ui/components/settings-page-header";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { Switch } from "@kilo-desktop/ui/components/switch";

import { domainMapVisibility, useDomainMapVisible } from "./visibility";

/** Row in Settings → Developer → Tools opting into showing the 3D Domain Map in the right sidebar. */
export function DomainMapToolRow() {
	const visible = useDomainMapVisible();

	return (
		<SettingsTarget setting="kilo.domain-map/domain-map" data-qa-id="domain-map-tool-row">
			<SummaryCard.Row>
				<SummaryCard.Content>
					<SummaryCard.Title>
						<label htmlFor="domain-map-visible">Domain Map</label>
					</SummaryCard.Title>
					<SummaryCard.Description className="line-clamp-none">
						Inspect live domain objects, subscriptions, and events in 3D.
					</SummaryCard.Description>
				</SummaryCard.Content>
				<SummaryCard.Actions>
					<Switch
						id="domain-map-visible"
						data-qa-id="domain-map-visible-toggle"
						checked={visible}
						onCheckedChange={(checked) => domainMapVisibility.set(checked)}
					/>
				</SummaryCard.Actions>
			</SummaryCard.Row>
		</SettingsTarget>
	);
}
