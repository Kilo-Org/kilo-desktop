import {
	click,
	expectElementToBeHidden,
	expectElementToBeVisible,
	fill,
	getLocatorByTestId,
	pressPageKeyboard,
} from "@anaconda/playwright-utils";

import { runFromCommandPalette } from "../shell/command-palette.js";

/**
 * Page object for kilo.work-sessions' workspace dialogs (a kilo.shell dialog),
 * reached through their commands in the command palette.
 */
export class WorkspacesPage {
	private readonly createDialog = () => getLocatorByTestId("workspace-create-dialog");
	private readonly manager = () => getLocatorByTestId("workspace-manager-dialog");
	private readonly settings = () => getLocatorByTestId("workspace-settings-dialog");

	/** Adds a workspace (Local folder source) from the folder the (stubbed) native picker returns. */
	async addWorkspaceFromPicker(folderName: string): Promise<void> {
		await runFromCommandPalette("kilo.work-sessions/add-workspace");
		await expectElementToBeVisible(this.createDialog(), "Add workspace should open New workspace");
		await click(getLocatorByTestId("workspace-source-kilo.work-sessions/local-folder"));
		await click(getLocatorByTestId("workspace-folder-dropzone"));
		await expectElementToBeVisible(
			this.createDialog().getByText(folderName, { exact: true }),
			"The picked folder should be listed",
		);
		await click(this.createDialog().getByRole("button", { name: "Create workspace" }));
		await expectElementToBeHidden(this.createDialog(), {
			message: "New workspace should close once the workspace is created",
		});
	}

	/** Renames a workspace on its settings' Overview, opened from Manage workspaces. */
	async renameFromSettings(name: string, newName: string): Promise<void> {
		await runFromCommandPalette("kilo.work-sessions/manage-workspaces");
		await click(this.manager().getByRole("button", { name: `Workspace settings for ${name}` }));
		await expectElementToBeVisible(
			this.settings().getByRole("heading", { name: "Overview" }),
			"Workspace settings should open on Overview",
		);
		await fill(this.settings().getByTestId("workspace-settings-name"), newName);
		await pressPageKeyboard("Enter");
		await expectElementToBeVisible(
			this.settings().getByTestId("workspace-settings-picker").getByText(newName, { exact: true }),
			"The workspace picker should show the saved name",
		);
		await pressPageKeyboard("Escape");
		await expectElementToBeHidden(this.settings(), {
			message: "Escape should close workspace settings",
		});
	}

	async verifyListed(name: string): Promise<void> {
		await runFromCommandPalette("kilo.work-sessions/manage-workspaces");
		await expectElementToBeVisible(
			this.manager().getByText(name, { exact: true }),
			`Manage workspaces should list ${name}`,
		);
		await pressPageKeyboard("Escape");
	}
}
