import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";

import { SettingsGroup } from "./settings-parts";
import { TemplateCards } from "./TemplateCards";
import { WorkbookCards } from "./WorkbookCards";

/** Settings → Workbooks: the person's workbooks, then the templates new ones are made from. */
export function WorkbooksSettings() {
	return (
		<div className="@container flex min-w-0 flex-col gap-6" data-qa-id="workbooks-settings">
			<SettingsPageHeader />
			<WorkbookCards />
			<SettingsGroup title="Templates" qaId="workbooks-settings-templates">
				<TemplateCards />
			</SettingsGroup>
		</div>
	);
}
