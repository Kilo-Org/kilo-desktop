import { NotebookTabsIcon } from "lucide-react";

import { definePlugin } from "@kilo-desktop/kernel";
import { ToolRenderer } from "@kilo-desktop/plugin-chat/contracts";
import { SettingsSection } from "@kilo-desktop/plugin-shell/contracts";
import {
	NewWorkSessionSettingPoint,
	WorkSessionAction,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { FilingReceipt } from "./FilingReceipt";
import { WorkbookChip } from "./WorkbookChip";
import { createWorkbookSelection } from "./workbook-selection";
import { workbookSetting } from "./WorkbookSetting";
import { WorkbooksSettings } from "./WorkbooksSettings";

/**
 * kilo.workbooks in each window: the Workbook setting in the New Session
 * page's location row, the open session's workbook chip, the workbook
 * tools' filing receipts in chats and Settings → Workbooks, all behind the
 * `workbooks` flag.
 */
export const workbooksWebEntry = definePlugin({
	register(sdk) {
		sdk.extensions.implement(
			NewWorkSessionSettingPoint,
			"workbook",
			workbookSetting(sdk, createWorkbookSelection()),
		);
		sdk.extensions.implement(WorkSessionAction, "workbook", WorkbookChip);
		sdk.extensions.implement(ToolRenderer, "receipts", { component: FilingReceipt });
		sdk.extensions.implement(SettingsSection, "workbooks", {
			component: WorkbooksSettings,
			icon: NotebookTabsIcon,
		});
	},
});
