import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import {
	click,
	expectElementToBeChecked,
	expectElementNotToBeChecked,
	expectElementToBeDisabled,
	expectElementToBeEnabled,
	expectElementToBeHidden,
	expectElementToBeVisible,
	expectElementToContainText,
	expectElementToHaveAttribute,
	expectElementToHaveCount,
	expectElementToHaveText,
	expectElementToHaveValue,
	expectElementValueToBeEmpty,
	expectElementValueNotToBeEmpty,
	fill,
	getLocator,
	getLocatorByRole,
	getLocatorByTestId,
	getLocatorByText,
	getPage,
	getText,
	isElementVisible,
	pressPageKeyboard,
} from "@anaconda/playwright-utils";
import { expect, type ElectronApplication, type Locator } from "@playwright/test";

import { type CondaSandbox, environmentsData } from "../../testdata/environments.js";

/** Slack past the 2s budget granted to read the observer once it stops or shows the row. */
const LOAD_RESULT_GRACE_MS = 5_000;

/**
 * The Conda Environments settings page body (kilo.environments) in the packaged app. Opening the
 * section and its heading belong to `SettingsPage`; the panel's own controls are covered by the
 * plugin's browser tests, so this checks only what needs the real conda bridge: the list settles
 * and shows the sandbox's seeded environment.
 */
type SortFieldLabel =
	| (typeof environmentsData.sortLabels)["name"]
	| (typeof environmentsData.sortLabels)["location"];
type SortDirectionLabel =
	| (typeof environmentsData.sortLabels)["ascending"]
	| (typeof environmentsData.sortLabels)["descending"];

export class EnvironmentsPage {
	private readonly provider = () => getLocatorByTestId("environments-provider-conda");
	private readonly unavailableMessage = () =>
		getLocatorByTestId("environments-unavailable-message");
	private readonly pageRoot = () => getLocatorByTestId("environments-page");
	private readonly list = () => getLocatorByTestId("environments-conda-list");
	private readonly emptyList = () => getLocatorByTestId("environments-conda-empty");
	private readonly loadError = () => getLocatorByTestId("environments-conda-error");
	private readonly rows = () => this.list().getByTestId("environments-conda-row");
	// Rows are found by prefix: a host environment may share the seeded name, never its sandbox path.
	private readonly rowAt = (prefix: string) =>
		this.rows().filter({
			has: getLocatorByTestId("environments-conda-prefix").and(
				getLocatorByText(prefix, { exact: true }),
			),
		});
	private readonly rowName = (prefix: string) =>
		this.rowAt(prefix).getByTestId("environments-conda-name");
	private readonly rowByName = (name: string) =>
		this.rows().filter({
			has: getLocatorByTestId("environments-conda-name").and(
				getLocatorByText(name, { exact: true }),
			),
		});
	private readonly rowActions = (prefix: string) =>
		this.rowAt(prefix).getByTestId("environments-row-actions");
	private readonly rowOpen = (prefix: string) =>
		this.rowAt(prefix).getByTestId("environments-conda-row-open");
	private readonly rowDeleteMenuItem = () => getLocatorByTestId("environments-row-delete");
	private readonly deleteConfirmButton = () => getLocatorByTestId("environments-delete-submit");
	private readonly deleteDialog = () => getLocatorByTestId("environments-delete-dialog");
	private readonly deleteCancelButton = () =>
		this.deleteDialog().getByRole("button", { name: "Cancel" });
	private readonly rowCloneMenuItem = () => getLocatorByTestId("environments-row-clone");
	private readonly cloneDialog = () => getLocatorByTestId("environments-clone-dialog");
	private readonly cloneNameInput = () => getLocatorByTestId("environments-clone-name");
	private readonly cloneSubmit = () => getLocatorByTestId("environments-clone-submit");
	private readonly cloneCancel = () => this.cloneDialog().getByRole("button", { name: "Cancel" });
	private readonly cloneClose = () => this.cloneDialog().getByRole("button", { name: "Close" });
	// The name field's inline error (the dialog has no dedicated test id for it).
	private readonly cloneNameError = () =>
		this.cloneNameInput().locator(
			"xpath=ancestor::*[@data-slot='field'][1]//*[@data-slot='field-error']",
		);
	private readonly clonedPrefix = (newName: string) => path.join(this.sandbox.envsDir, newName);
	private readonly controls = () => getLocatorByTestId("environments-controls");
	private readonly newEnvironmentMenu = () => getLocatorByTestId("environments-new-menu");
	private readonly createMenuItem = () => getLocatorByTestId("environments-create-item");
	private readonly createDialog = () => getLocatorByTestId("environments-create-dialog");
	private readonly createNameInput = () => getLocatorByTestId("environments-create-name");
	private readonly createLocationInput = () => getLocatorByTestId("environments-create-location");
	private readonly createSubmit = () => getLocatorByTestId("environments-create-submit");
	private readonly createSuccess = () => getLocatorByTestId("environments-create-success");
	private readonly createPackageRow = (name: string) =>
		getLocatorByTestId("environments-create-package-row").filter({ hasText: name });
	private readonly createPackageCheckbox = (name: string) =>
		getLocatorByTestId(`environments-create-package-checkbox-${name}`);
	private readonly createSelectedList = () =>
		getLocatorByTestId("environments-create-selected-list");
	private readonly createSelectedItem = (name: string) =>
		getLocatorByTestId("environments-create-selected-item").filter({ hasText: name });
	private readonly installLinkDialog = () => getLocatorByTestId("environments-install-link-dialog");
	private readonly installLinkEnv = (name: string) =>
		getLocatorByTestId("environments-install-link-env").filter({ hasText: name });
	private readonly installLinkSearch = () => getLocatorByTestId("environments-install-link-search");
	private readonly installLinkEmpty = () => getLocatorByTestId("environments-install-link-empty");
	private readonly installLinkCancel = () => getLocatorByTestId("environments-install-link-cancel");
	private readonly createPrefixError = () => getLocatorByTestId("environments-create-prefix-error");
	private readonly createCancelButton = () =>
		this.createDialog().getByRole("button", { name: "Cancel" });
	private readonly importMenuItem = () => getLocatorByTestId("environments-import-item");
	private readonly importDialog = () => getLocatorByTestId("environments-import-dialog");
	private readonly importDropzone = () => getLocatorByTestId("environments-import-dropzone");
	private readonly importBrowseButton = () => getLocatorByTestId("environments-import-browse");
	private readonly importFileDisplay = () => getLocatorByTestId("environments-import-file-display");
	private readonly importFilePreview = () => getLocatorByTestId("environments-import-file-preview");
	private readonly importPolicyNote = () => getLocatorByTestId("environments-import-policy-note");
	private readonly importNameInput = () => getLocatorByTestId("environments-import-name");
	private readonly importSubmitButton = () => getLocatorByTestId("environments-import-submit");
	private readonly importCancelButton = () =>
		this.importDialog().getByRole("button", { name: "Cancel" });
	private readonly importRemoveFileButton = () =>
		this.importDialog().getByRole("button", { name: "Remove file" });
	// Sonner's toast <li> has no role or test id; find the one carrying a title.
	private readonly toastWithTitle = (title: string) =>
		getLocator("[data-sonner-toast]").filter({
			has: getLocatorByText(title, { exact: true }),
		});
	// Failed-job toasts never auto-dismiss (`duration: Infinity`); Sonner marks them
	// with data-type="error", which lets teardown clear any of them without a title.
	private readonly errorToast = () => getLocator('[data-sonner-toast][data-type="error"]');
	private readonly sandboxLocationOption = () =>
		getLocatorByRole("option").filter({ hasText: this.sandbox.envsDir });
	private readonly searchInput = () => getLocatorByTestId("environments-search-input");
	private readonly clearSearchButton = () =>
		getLocatorByRole("button", { name: environmentsData.search.clearLabel });
	private readonly filteredEmptyState = () =>
		getLocatorByTestId("environments-conda-empty-filtered");
	private readonly sortMenu = () => getLocatorByTestId("environments-sort-menu");
	private readonly sortByMenuItem = () =>
		getLocatorByRole("menuitem").filter({ hasText: environmentsData.sortLabels.sortBy });
	private readonly orderMenuItem = () =>
		getLocatorByRole("menuitem").filter({ hasText: environmentsData.sortLabels.order });
	private readonly sortOption = (label: string) =>
		getLocatorByRole("menuitemradio", { name: label });
	private readonly environmentNames = () => getLocatorByTestId("environments-conda-name");
	private readonly rowsWithout = (fragment: string) =>
		this.rows().filter({ hasNotText: new RegExp(fragment, "i") });
	private readonly matchingEnvironmentNames = (pattern: RegExp) =>
		this.environmentNames().filter({ hasText: pattern });
	private readonly environmentDetail = () => getLocatorByTestId("environments-conda-detail");
	private readonly environmentDetailName = () =>
		getLocatorByTestId("environments-conda-detail-name");
	private readonly environmentDetailPrefix = () =>
		getLocatorByTestId("environments-conda-detail-prefix");
	// In the Settings modal the page header drops its back button; the section crumb is the
	// back control, wired to the detail's onBack.
	private readonly settingsBreadcrumbSection = () =>
		getLocatorByTestId("settings-breadcrumb-section");
	private readonly environmentDetailActions = () =>
		getLocatorByTestId("environments-conda-detail-actions");
	private readonly environmentDetailCloneMenuItem = () =>
		getLocatorByRole("menuitem", { name: /^Clone$/ });
	private readonly environmentDetailDeleteMenuItem = () =>
		getLocatorByRole("menuitem", { name: /^Delete$/ });
	private readonly environmentDetailPackages = () =>
		this.environmentDetail().getByTestId("environments-conda-detail-table");
	private readonly environmentDetailEmpty = () =>
		this.environmentDetail().getByTestId("environments-conda-detail-empty");
	private readonly environmentDetailAddPackage = () =>
		// The Settings modal portals the page header's actions out of the detail subtree.
		getLocatorByTestId("settings-section-actions").getByTestId("environments-conda-detail-add-pkg");
	// The badge rides the page header's title slot, which the Settings modal portals out of the
	// detail subtree, so it is located by test id alone.
	private readonly pythonVersionBadge = () =>
		getLocatorByTestId("environments-conda-detail-python");
	private readonly addPackageDialog = () => getLocatorByTestId("environments-conda-add-pkg-dialog");
	private readonly addPackageSearch = () => getLocatorByTestId("environments-conda-add-pkg-search");
	private readonly addPackageChannelsButton = () =>
		getLocatorByTestId("environments-conda-add-pkg-channels-btn");
	private readonly channelChooser = () => getLocatorByTestId("environments-channel-chooser");
	private readonly channelOption = (channel: string) =>
		getLocatorByTestId(`environments-channel-option-${channel}`);
	// conda reports the configured channel verbatim (no platform subdir) in the chooser.
	private readonly localChannel = () => this.channelOption(this.sandbox.channelUrl);
	private readonly addPackageRow = (name: string) =>
		getLocatorByTestId("environments-conda-add-pkg-row").filter({ hasText: name });
	private readonly addPackageRowName = (name: string) =>
		this.addPackageRow(name).getByText(name, { exact: true });
	private readonly addPackageCancelButton = () =>
		this.addPackageDialog().getByRole("button", { name: "Cancel" });
	private readonly addPackageInstall = () =>
		getLocatorByTestId("environments-conda-add-pkg-install-btn");
	private readonly detailPackageRow = (name: string) =>
		this.environmentDetail().getByTestId("environments-conda-detail-row").filter({ hasText: name });
	private readonly detailPackageActions = (name: string) =>
		this.detailPackageRow(name).getByTestId("environments-conda-detail-row-actions");
	private readonly removePackageMenuItem = () =>
		getLocatorByRole("menuitem", {
			name: new RegExp(`^${environmentsData.packageActions.removeLabel}`),
		});
	private readonly removePackageConfirm = () =>
		getLocatorByTestId("environments-conda-remove-pkg-confirm-btn");
	private readonly removePackageDialog = () =>
		getLocatorByTestId("environments-conda-remove-pkg-dialog");
	private readonly removePackageCancel = () =>
		this.removePackageDialog().getByRole("button", { name: "Cancel" });
	private readonly environmentDetailSearch = () =>
		this.environmentDetail().getByTestId("environments-conda-detail-search");
	private readonly clearPackageFiltersButton = () =>
		this.environmentDetail().getByRole("button", {
			name: environmentsData.packageDetail.clearFiltersLabel,
		});
	private readonly detailPackageCheckbox = (name: string) =>
		this.detailPackageRow(name).getByRole("checkbox", { name: `Select ${name}` });
	private readonly detailPackageUpgradeBadge = (name: string) =>
		this.detailPackageRow(name).getByTestId("environments-conda-detail-upgrade-badge");
	private readonly detailPackageSource = (name: string) =>
		this.detailPackageRow(name).getByTestId("environments-conda-detail-source");
	private readonly detailPackageChannel = (name: string) =>
		this.detailPackageRow(name).getByTestId("environments-conda-detail-channel");
	private readonly environmentDetailUpdateAll = () =>
		getLocatorByTestId("settings-section-actions").getByTestId(
			"environments-conda-detail-update-all",
		);
	private readonly bulkBar = () => getLocatorByTestId("environments-conda-detail-bulk-bar");
	private readonly bulkRemoveButton = () =>
		getLocatorByTestId("environments-conda-detail-bulk-remove");
	private readonly bulkRemoveDialog = () =>
		getLocatorByTestId("environments-conda-bulk-remove-dialog");
	private readonly bulkRemoveConfirm = () =>
		getLocatorByTestId("environments-conda-bulk-remove-confirm-btn");
	private readonly addPackageSearchEmpty = () =>
		getLocatorByTestId("environments-conda-add-pkg-empty");
	private readonly addPackageRowInstalledBadge = (name: string) =>
		this.addPackageRow(name).getByTestId("environments-conda-add-pkg-row-installed");
	private readonly addPackageRowCheckbox = (name: string) =>
		getLocatorByTestId(`environments-conda-add-pkg-checkbox-${name}`);
	private readonly addPackageSelectedItem = (name: string) =>
		getLocatorByTestId("environments-conda-add-pkg-selected-item").filter({ hasText: name });
	private readonly addPackagePreviewError = () =>
		getLocatorByTestId("environments-conda-add-pkg-preview-error");
	private readonly detailViewMenu = () => getLocatorByTestId("environments-conda-detail-view-menu");
	private readonly updateDialog = () =>
		getLocatorByTestId("environments-conda-update-confirm-dialog");
	private readonly updatePreview = () =>
		getLocatorByTestId("environments-conda-update-confirm-preview");
	private readonly updateConfirm = () =>
		getLocatorByTestId("environments-conda-update-confirm-btn");

	constructor(
		private readonly sandbox: CondaSandbox,
		private readonly electronApp: ElectronApplication,
	) {}

	/**
	 * Waits past sign-in and the bridge's warm-up within one `settledTimeoutMs` budget, and fails
	 * with the page's own text if the bridge is unavailable or the list failed to load.
	 */
	async waitForEnvironmentsLoaded(): Promise<void> {
		const deadline = Date.now() + environmentsData.settledTimeoutMs;
		const remaining = () => Math.max(deadline - Date.now(), 1);
		await expectElementToBeVisible(this.provider().or(this.unavailableMessage()), {
			message:
				"Conda Environments should open once Kilo sign-in and the conda bridge status resolve",
			// Shares the settled budget: sign-in and the bridge status may both be pending.
			timeout: remaining(),
		});
		await this.throwIfShown(this.unavailableMessage(), "Conda Environments is unavailable");
		await expectElementToBeVisible(this.list().or(this.emptyList()).or(this.loadError()), {
			message: "The environment list should finish loading once the conda bridge is ready",
			// Same shared budget: the list can load only after the bridge is ready.
			timeout: remaining(),
		});
		await this.throwIfShown(this.loadError(), "Conda Environments failed to load");
	}

	/**
	 * Arms an in-renderer observer that times the page's own render of the list, from the section
	 * entry's activation to the first frame showing `name`'s row. Arm it while a different section
	 * is shown, then call `openSectionAgainAndVerifyListLoadWithin` to navigate in. The click
	 * listener fires before the router re-renders (never in the previous section's paint), and the
	 * end frame only exists once the freshly mounted panel has painted the seeded row. The loop
	 * stops after `environmentsData.settledTimeoutMs` so a row that never paints cannot keep
	 * polling the worker-shared app.
	 */
	async armEnvironmentListLoadObserver(name: string): Promise<void> {
		const expectedPrefix = path.join(this.sandbox.envsDir, name);
		await getPage().evaluate(
			({ expectedPrefix, maxWaitMs }) => {
				type Record = {
					startedAt: number | null;
					shownAt: number | null;
					rafId: number | null;
					onClick: ((event: Event) => void) | null;
				};
				const target = window as unknown as { __envListLoad?: Record };
				// Re-arming must not leave the previous loop or listener running.
				const previous = target.__envListLoad;
				if (previous?.rafId != null) cancelAnimationFrame(previous.rafId);
				if (previous?.onClick) {
					document.removeEventListener("click", previous.onClick, true);
				}
				const record: Record = { startedAt: null, shownAt: null, rafId: null, onClick: null };
				target.__envListLoad = record;
				// Capture phase, before the router handles the click: this is the section entry's
				// activation, so the click round trip is never charged to the budget.
				const onClick = (event: Event): void => {
					const entry = (event.target as Element | null)?.closest(
						'[data-qa-id="settings-section-environments"]',
					);
					if (entry) record.startedAt ??= performance.now();
				};
				document.addEventListener("click", onClick, true);
				record.onClick = onClick;
				const visible = (node: Element): boolean => {
					const rect = node.getBoundingClientRect();
					const style = getComputedStyle(node);
					return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden";
				};
				// Static test ids: evaluating in the page has no locator helpers, so these mirror the
				// row/prefix ids used by the page object.
				const hasRow = (): boolean =>
					Array.from(document.querySelectorAll('[data-qa-id="environments-conda-row"]')).some(
						(row) =>
							visible(row) &&
							Array.from(row.querySelectorAll('[data-qa-id="environments-conda-prefix"]')).some(
								(prefixNode) => prefixNode.textContent === expectedPrefix,
							),
					);
				// Bound the loop so a row that never appears (or a page error) does not poll the
				// worker-shared app forever; the caller reads the recorded timestamps to stop waiting.
				const giveUpAt = performance.now() + maxWaitMs;
				const tick = (): void => {
					if (record.startedAt !== null && hasRow()) {
						record.shownAt = performance.now();
						record.rafId = null;
						return;
					}
					if (performance.now() > giveUpAt) {
						record.rafId = null;
						return;
					}
					record.rafId = requestAnimationFrame(tick);
				};
				record.rafId = requestAnimationFrame(tick);
			},
			{ expectedPrefix, maxWaitMs: environmentsData.settledTimeoutMs },
		);
	}

	/**
	 * Opens the Environments section again and fails unless the observer saw the seeded row within
	 * `budgetMs` of the section entry's activation. Prefers the page's own load error over a
	 * generic timeout, and stops at the budget plus a short grace.
	 */
	async openSectionAgainAndVerifyListLoadWithin(budgetMs: number): Promise<void> {
		await click(getLocatorByTestId("settings-section-environments"));
		await this.verifyEnvironmentListLoadWithin(budgetMs);
	}

	/** Fails unless the armed observer saw the seeded row within `budgetMs` of the section click. */
	private async verifyEnvironmentListLoadWithin(budgetMs: number): Promise<void> {
		const result = await this.readLoadObservation(budgetMs);
		await this.throwIfShown(this.loadError(), "Conda Environments failed to load");
		if (result.startedAt === null || result.shownAt === null) {
			throw new Error(
				`The environment list did not render within ${budgetMs}ms of opening the section`,
			);
		}
		const elapsed = result.shownAt - result.startedAt;
		if (elapsed > budgetMs) {
			throw new Error(
				`The environment list took ${Math.round(elapsed)}ms, over the ${budgetMs}ms budget`,
			);
		}
	}

	/** The page states that the bridge payload is missing instead of rendering blank. */
	async verifyUnavailable(): Promise<void> {
		await expectElementToBeVisible(this.pageRoot(), {
			message: "The Conda Environments page should render",
			// Settings can render before the plugin's unavailable status arrives.
			timeout: environmentsData.settledTimeoutMs,
		});
		await expectElementToContainText(
			this.unavailableMessage(),
			"Conda Environments is unavailable. The conda bridge payload was not found. Check the application logs for details.",
			{
				message: "The page should state why Conda Environments is unavailable",
				// Same budget: the message appears with the unavailable status.
				timeout: environmentsData.settledTimeoutMs,
			},
		);
	}

	async verifyEnvironmentListed(name: string): Promise<void> {
		const prefix = path.join(this.sandbox.envsDir, name);
		await expectElementToBeVisible(
			this.rowAt(prefix),
			`The sandbox environment at "${prefix}" should be listed`,
		);
		await expectElementToHaveText(this.rowName(prefix), name, {
			message: `The environment at "${prefix}" should be named "${name}"`,
		});
	}

	/** The named environment is visible in the current, possibly filtered, list. */
	async verifyEnvironmentVisibleByName(name: string): Promise<void> {
		await expectElementToBeVisible(
			this.rowByName(name),
			`The environment "${name}" should be listed`,
		);
	}

	/** The named environment is absent from the current, possibly filtered, list. */
	async verifyEnvironmentHiddenByName(name: string): Promise<void> {
		await expectElementToBeHidden(
			this.rowByName(name),
			`The environment "${name}" should be filtered out`,
		);
	}

	/** Every listed row matches `fragment` in its name or prefix, as the filter does. */
	async verifyAllEnvironmentRowsContain(fragment: string): Promise<void> {
		await expectElementToBeHidden(
			this.rowsWithout(fragment),
			`Every listed environment should contain "${fragment}" in its name or prefix`,
		);
	}

	/** Deletes an environment through its row menu and confirmation dialog. */
	async deleteEnvironment(name: string): Promise<void> {
		const prefix = path.join(this.sandbox.envsDir, name);
		await click(this.rowActions(prefix));
		await click(this.rowDeleteMenuItem());
		await click(this.deleteConfirmButton());
	}

	/** The deleted environment is gone from the list. */
	async verifyEnvironmentDeleted(name: string): Promise<void> {
		const prefix = path.join(this.sandbox.envsDir, name);
		await expectElementToBeHidden(this.rowAt(prefix), {
			message: `Deleting "${name}" should remove its row`,
			// The list invalidates only after the bridge's delete transaction finishes.
			timeout: environmentsData.deleteTimeoutMs,
		});
	}

	/** Opens the Clone dialog from the named environment's row menu. */
	async openCloneDialog(sourceName: string): Promise<void> {
		const prefix = path.join(this.sandbox.envsDir, sourceName);
		await click(this.rowActions(prefix));
		await click(this.rowCloneMenuItem());
		await expectElementToBeVisible(this.cloneDialog(), "The Clone dialog should open");
	}

	/** Replaces the prefilled clone name. */
	async typeCloneName(name: string): Promise<void> {
		await fill(this.cloneNameInput(), name);
	}

	/** Submits the Clone dialog. */
	async submitClone(): Promise<void> {
		await click(this.cloneSubmit());
	}

	/** Cancels the Clone dialog and checks it closes. */
	async cancelCloneDialog(): Promise<void> {
		await click(this.cloneCancel());
		await expectElementToBeHidden(this.cloneDialog(), "Cancel should close the Clone dialog");
	}

	/** Dismisses the Clone dialog via its close (X) button. */
	async closeCloneDialog(): Promise<void> {
		await click(this.cloneClose());
		await expectElementToBeHidden(
			this.cloneDialog(),
			"The close button should dismiss the Clone dialog",
		);
	}

	/** Submitting an invalid name shows the name rule and keeps the dialog open. */
	async verifyCloneNameRejected(message: string): Promise<void> {
		await expectElementToContainText(this.cloneNameError(), message, {
			message: `The Clone dialog should reject the name: "${message}"`,
		});
		await expectElementToBeVisible(
			this.cloneDialog(),
			"The Clone dialog should stay open while the name is invalid",
		);
	}

	/**
	 * Closes the Clone dialog, but not only safely: nothing may start a clone. Absence on screen
	 * proves nothing, since a copy started by mistake lands late (the bridge copies asynchronously),
	 * so this watches the sandbox's environment registry on disk — where any clone would have to
	 * appear — for the whole `cloneTimeoutMs` window. It fails the instant the name shows up, and
	 * only succeeds once the full window has passed with it still absent; a read error fails too
	 * rather than reading as "no clone".
	 */
	async verifyNoEnvironmentCloned(name: string): Promise<void> {
		const deadline = Date.now() + environmentsData.cloneTimeoutMs;
		await expect(async () => {
			const names = await readdir(this.sandbox.envsDir);
			if (names.includes(name)) throw new Error(`Dismissing the Clone dialog created "${name}"`);
			// The window is only over once the whole budget has elapsed with the name still absent.
			if (Date.now() < deadline) throw new Error("still watching the registry");
		}).toPass({ intervals: [250, 500, 1_000], timeout: environmentsData.cloneTimeoutMs + 5_000 });
	}

	/** Reads the observer armed by `armEnvironmentListLoadObserver` once it stops or shows the row. */
	private readLoadObservation(
		budgetMs: number,
	): Promise<{ startedAt: number | null; shownAt: number | null }> {
		const timeout = budgetMs + LOAD_RESULT_GRACE_MS;

		return getPage().evaluate(
			async ({ timeout }) => {
				const record = (
					window as unknown as {
						__envListLoad?: {
							startedAt: number | null;
							shownAt: number | null;
							rafId: number | null;
						};
					}
				).__envListLoad;
				const giveUpAt = performance.now() + timeout;
				while (performance.now() < giveUpAt) {
					if (!record || record.shownAt !== null || record.rafId === null) {
						return { startedAt: record?.startedAt ?? null, shownAt: record?.shownAt ?? null };
					}
					await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
				}
				return { startedAt: record?.startedAt ?? null, shownAt: record?.shownAt ?? null };
			},
			{ timeout },
		);
	}

	/** Clones an environment through its row menu, renaming the copy to `newName`. */
	async cloneEnvironment(sourceName: string, newName: string): Promise<void> {
		await this.openCloneDialog(sourceName);
		await this.typeCloneName(newName);
		await this.submitClone();
	}

	/**
	 * The clone closes the dialog and appears in the list under its new name, once the bridge
	 * finishes copying. A bridge failure keeps the dialog open with an inline error (still
	 * "visible"), so this settles on either outcome and reports the error text.
	 */
	async verifyEnvironmentCloned(newName: string): Promise<void> {
		const prefix = this.clonedPrefix(newName);
		const dialog = this.cloneDialog();
		const failure = getLocatorByTestId("environments-clone-error");
		await expect(async () => {
			const dialogClosed = !(await dialog.isVisible());
			const errorShown = await failure.isVisible();
			if (!dialogClosed && !errorShown) {
				throw new Error("The Clone dialog is still open without an inline error");
			}
		}).toPass({ timeout: environmentsData.cloneTimeoutMs, intervals: [250, 500, 1_000] });
		await this.throwIfShown(failure, `Cloning "${newName}" failed`);
		await expectElementToBeVisible(this.rowAt(prefix), {
			message: `The cloned environment at "${prefix}" should be listed`,
			// The list invalidates only after the bridge's clone transaction finishes.
			timeout: environmentsData.cloneTimeoutMs,
		});
		await expectElementToHaveText(this.rowName(prefix), newName, {
			message: `The cloned environment at "${prefix}" should be named "${newName}"`,
		});
	}

	/** Opens an environment and waits for its package list to settle. */
	async openEnvironment(name: string): Promise<void> {
		const prefix = path.join(this.sandbox.envsDir, name);
		await click(this.rowOpen(prefix));
		await expectElementToBeVisible(
			this.environmentDetail(),
			`Opening "${name}" should show its environment detail`,
		);
		await expectElementToBeVisible(
			this.environmentDetailPackages().or(this.environmentDetailEmpty()),
			{
				message: `The package list for "${name}" should finish loading`,
				// The package list is fetched through the bridge after the detail opens.
				timeout: environmentsData.packageTimeoutMs,
			},
		);
	}

	/** Opens an environment and verifies its detail heading names the environment and prefix. */
	async verifyEnvironmentDetail(environmentName: string): Promise<void> {
		await this.openEnvironment(environmentName);
		await this.verifyEnvironmentDetailHeading(environmentName);
	}

	/** The detail heading names the open environment and shows its prefix. */
	async verifyEnvironmentDetailHeading(environmentName: string): Promise<void> {
		const prefix = path.join(this.sandbox.envsDir, environmentName);
		await expectElementToHaveText(this.environmentDetailName(), environmentName, {
			message: `The detail heading should name "${environmentName}"`,
		});
		await expectElementToHaveText(this.environmentDetailPrefix(), prefix, {
			message: `The detail heading should show the prefix "${prefix}"`,
		});
	}

	/** The Settings breadcrumb's section crumb returns the detail to the environment list. */
	async goBackToEnvironmentList(): Promise<void> {
		await click(this.settingsBreadcrumbSection());
		await expectElementToBeHidden(
			this.environmentDetail(),
			"Back should close the environment detail",
		);
		await expectElementToBeVisible(
			this.controls(),
			"Back should return to the environments list controls",
		);
	}

	/** The Clone dialog closes once the copy finishes; the list refetches behind it. */
	async waitForCloneDialogToClose(): Promise<void> {
		await expectElementToBeHidden(this.cloneDialog(), {
			message: "The Clone dialog should close once the copy finishes",
			timeout: environmentsData.cloneTimeoutMs,
		});
	}

	/** Opens the Clone dialog from the environment detail header's action menu. */
	async openCloneDialogFromDetail(sourceName: string): Promise<void> {
		await this.openEnvironment(sourceName);
		await click(this.environmentDetailActions());
		await click(this.environmentDetailCloneMenuItem());
		await expectElementToBeVisible(
			this.cloneDialog(),
			"Clone from the detail menu should open the Clone dialog",
		);
	}

	/** Opens the Delete confirmation from the environment detail header's action menu. */
	async openDeleteDialogFromDetail(environmentName: string): Promise<void> {
		await this.openEnvironment(environmentName);
		await click(this.environmentDetailActions());
		await click(this.environmentDetailDeleteMenuItem());
		await expectElementToBeVisible(
			this.deleteDialog(),
			"Delete from the detail menu should open the confirmation dialog",
		);
		await expectElementToContainText(this.deleteDialog(), `Delete ${environmentName}?`, {
			message: `The confirmation should ask about deleting "${environmentName}"`,
		});
	}

	/** Cancel closes the Delete confirmation without removing the environment. */
	async cancelDeleteDialog(): Promise<void> {
		await click(this.deleteCancelButton());
		await expectElementToBeHidden(
			this.deleteDialog(),
			"Cancel should close the delete confirmation",
		);
	}

	/** Closes the Delete confirmation when a test leaves it open, so the next test starts clean. */
	async dismissDeleteDialogIfOpen(): Promise<void> {
		// Probe only: skip cleanup when no dialog is open.
		if (!(await this.deleteDialog().isVisible())) return;
		await click(this.deleteCancelButton());
		await expectElementToBeHidden(
			this.deleteDialog(),
			"The Delete dialog should close between tests",
		);
	}

	/** Confirms deleting the open environment; the detail returns to the list once it is gone. */
	async deleteEnvironmentFromDetail(environmentName: string): Promise<void> {
		await click(this.deleteConfirmButton());
		await expectElementToBeHidden(
			this.deleteDialog(),
			"Confirming delete should close the confirmation dialog",
		);
		await expectElementToBeVisible(this.controls(), {
			message: `Deleting "${environmentName}" from its detail should return to the environments list`,
			timeout: environmentsData.deleteTimeoutMs,
		});
		await this.verifyEnvironmentDeleted(environmentName);
	}

	/** The detail page reflects the Python version in the environment's package list. */
	async verifyPythonVersion(environmentName: string, version: string): Promise<void> {
		await this.openEnvironment(environmentName);
		await expectElementToContainText(this.pythonVersionBadge(), `Python ${version}`, {
			message: `The environment should report Python ${version}`,
		});
	}

	/** Opens an environment's Add Package dialog. */
	async openAddPackageDialog(environmentName: string): Promise<void> {
		await this.openEnvironment(environmentName);
		await click(this.environmentDetailAddPackage());
		await expectElementToBeVisible(this.addPackageDialog(), "The Add Package dialog should open");
	}

	/** Opens the channel chooser and leaves only the vendored channel selected. */
	async selectLocalPackageChannel(): Promise<void> {
		await click(this.addPackageChannelsButton());
		await expectElementToBeVisible(this.channelChooser(), "The channel chooser should open");
		// Wait for the configured channel before toggling: a late channel list
		// re-seeds every channel when the selection has been emptied.
		const localChannel = this.localChannel();
		await expectElementToBeVisible(
			localChannel,
			"The configured vendored channel should be offered",
		);
		// conda's reported channels decide what the chooser offers: it may list the
		// product channels (`defaults`, `conda-forge`) too, so only deselect those
		// that are present, then keep the vendored channel as the sole selection.
		await this.deselectChannelIfOffered(environmentsData.packageActions.defaultsChannel);
		await this.deselectChannelIfOffered(environmentsData.packageActions.condaForgeChannel);
		await expectElementToHaveAttribute(localChannel, "aria-checked", "true", {
			message: "The vendored package channel should stay selected",
		});
		await pressPageKeyboard("Escape");
		await expectElementToBeHidden(this.channelChooser(), "The channel chooser should close");
	}

	/**
	 * The channel chooser lists the configured vendored channel. The sandbox cannot fully isolate
	 * conda's condarc search (`$CONDARC` is appended, not exclusive; a developer's `~/.condarc` can
	 * still contribute channels), so this asserts the vendored channel is offered and selected,
	 * not which other channels a merged config may add.
	 */
	async verifyPackageChannels(): Promise<void> {
		await click(this.addPackageChannelsButton());
		await expectElementToBeVisible(this.channelChooser(), "The channel chooser should open");
		const localChannel = this.localChannel();
		await expectElementToBeVisible(
			localChannel,
			"The configured vendored channel should be listed",
		);
		await expectElementToHaveAttribute(localChannel, "aria-checked", "true", {
			message: "The configured vendored channel should start selected",
		});
		await pressPageKeyboard("Escape");
		await expectElementToBeHidden(this.channelChooser(), "The channel chooser should close");
	}

	/** Cancel closes the Add Package dialog without changing the environment. */
	async cancelAddPackageDialog(): Promise<void> {
		await click(this.addPackageCancelButton());
		await expectElementToBeHidden(
			this.addPackageDialog(),
			"Cancel should close the Add Package dialog",
		);
	}

	private async deselectChannelIfOffered(channel: string): Promise<void> {
		const option = this.channelOption(channel);
		// Probe only: the chooser offers product channels only when conda reports them.
		if (!(await option.isVisible())) return;
		await expectElementToHaveAttribute(option, "aria-checked", "true", {
			message: `The ${channel} channel should start selected when offered`,
		});
		await click(option);
		await expectElementToHaveAttribute(option, "aria-checked", "false", {
			message: `The ${channel} channel should be deselected`,
		});
	}

	/** Searches the Add Package dialog and selects a candidate without installing it. */
	async selectAddPackageCandidate(environmentName: string, packageName: string): Promise<void> {
		await this.openAddPackageDialog(environmentName);
		await this.selectLocalPackageChannel();
		await fill(this.addPackageSearch(), packageName);
		const row = this.addPackageRow(packageName);
		await expectElementToBeVisible(row, {
			message: `Search should find "${packageName}" in the local channel`,
			timeout: environmentsData.packageTimeoutMs,
		});
		await click(this.addPackageRowName(packageName));
	}

	/** A conflicting solve shows the preview error card, keeps Install locked, and retries. */
	async verifyAddPackagePreviewError(): Promise<void> {
		const card = this.addPackagePreviewError();
		await expectElementToBeVisible(card, {
			message: "A conflicting solve should show the dependency preview error",
			timeout: environmentsData.packageTimeoutMs,
		});
		await expectElementToBeDisabled(this.addPackageInstall(), {
			message: "Install should stay disabled while the solver preview fails",
		});
		await this.armPreviewRetryObserver();
		try {
			await click(card.getByRole("button", { name: "Try again" }));
			await expect
				.poll(() => this.readPreviewRetryStates(), {
					message: "Try again should run a fresh solve: error → resolving → error",
					timeout: environmentsData.packageTimeoutMs,
				})
				.toEqual(["error", "resolving", "error"]);
		} finally {
			await this.disconnectPreviewRetryObserver();
		}
		await expectElementToBeVisible(card, {
			message: "Retrying a conflicting solve should show the preview error again",
			timeout: environmentsData.packageTimeoutMs,
		});
		await expectElementToBeDisabled(this.addPackageInstall(), {
			message: "Install should stay disabled after the failed retry",
		});
		await this.cancelAddPackageDialog();
	}

	/**
	 * Observes the preview section before clicking Try again so even a fast second solve records
	 * its error → resolving → error transition instead of matching the first solve's error card.
	 */
	private async armPreviewRetryObserver(): Promise<void> {
		await getPage().evaluate(() => {
			const section = document.querySelector('[data-qa-id="environments-conda-add-pkg-preview"]');
			if (!section) throw new Error("The Add Package preview section is not mounted");
			type Observation = { states: string[]; observer: MutationObserver | null };
			const target = window as unknown as { __environmentsPreviewRetry?: Observation };
			target.__environmentsPreviewRetry?.observer?.disconnect();
			const observation: Observation = { states: [], observer: null };
			target.__environmentsPreviewRetry = observation;
			const snapshot = (): void => {
				const state = section.querySelector(
					'[data-qa-id="environments-conda-add-pkg-preview-error"]',
				)
					? "error"
					: Array.from(section.querySelectorAll("p")).some((node) =>
								node.textContent?.includes("Resolving dependencies"),
						  )
						? "resolving"
						: "other";
				if (observation.states[observation.states.length - 1] !== state) {
					observation.states.push(state);
				}
			};
			snapshot();
			const observer = new MutationObserver(snapshot);
			observer.observe(section, { childList: true, subtree: true, characterData: true });
			observation.observer = observer;
		});
	}

	private async readPreviewRetryStates(): Promise<string[]> {
		return getPage().evaluate(() => {
			const target = window as unknown as { __environmentsPreviewRetry?: { states: string[] } };
			return target.__environmentsPreviewRetry?.states ?? [];
		});
	}

	private async disconnectPreviewRetryObserver(): Promise<void> {
		await getPage().evaluate(() => {
			const target = window as unknown as {
				__environmentsPreviewRetry?: { observer: MutationObserver | null };
			};
			target.__environmentsPreviewRetry?.observer?.disconnect();
			delete target.__environmentsPreviewRetry;
		});
	}

	/** Installs the local channel's package through the Add Package dialog. */
	async addPackage(environmentName: string, packageName: string): Promise<void> {
		await this.openAddPackageDialog(environmentName);
		await this.selectLocalPackageChannel();
		await fill(this.addPackageSearch(), packageName);
		const row = this.addPackageRow(packageName);
		await expectElementToBeVisible(row, {
			message: `Search should find "${packageName}" in the local channel`,
			// The bridge's repodata search runs before the row can render.
			timeout: environmentsData.packageTimeoutMs,
		});
		await click(this.addPackageRowName(packageName));
		await expectElementToBeEnabled(this.addPackageInstall(), {
			message: "Install should enable once the solver preview finishes",
			// Install enables only after the solver preview job returns.
			timeout: environmentsData.packageTimeoutMs,
		});
		await click(this.addPackageInstall());
	}

	/** The install finished and the package is listed in the environment. */
	async verifyPackageInstalled(packageName: string): Promise<void> {
		await expectElementToBeHidden(this.addPackageDialog(), {
			message: "The Add Package dialog should close after a successful install",
			// The dialog closes after the install job's transaction completes.
			timeout: environmentsData.packageTimeoutMs,
		});
		await expectElementToBeVisible(this.detailPackageRow(packageName), {
			message: `The installed package "${packageName}" should appear in the environment`,
			// The detail refetches its package list after the install.
			timeout: environmentsData.packageTimeoutMs,
		});
	}

	/** Removes an installed package through its row's Remove action. */
	async removePackage(packageName: string): Promise<void> {
		await this.openRemovePackageDialog(packageName);
		await click(this.removePackageConfirm());
	}

	/** The removed package is gone from the environment's package list. */
	async verifyPackageRemoved(packageName: string): Promise<void> {
		await expectElementToBeHidden(this.detailPackageRow(packageName), {
			message: `Removing "${packageName}" should remove its row`,
			// The detail refetches its package list after the removal.
			timeout: environmentsData.packageTimeoutMs,
		});
	}

	/** Opens an environment and verifies each installed package's version, source, and channel. */
	async verifyInstalledPackages(
		environmentName: string,
		packages: readonly { name: string; version: string; source: string; channel: string }[],
	): Promise<void> {
		await this.openEnvironment(environmentName);
		for (const pkg of packages) {
			const row = this.detailPackageRow(pkg.name);
			await expectElementToBeVisible(row, {
				message: `"${environmentName}" should list the installed package "${pkg.name}"`,
			});
			await expectElementToContainText(row, pkg.version, {
				message: `"${pkg.name}" should show version ${pkg.version}`,
			});
			await expectElementToHaveText(this.detailPackageSource(pkg.name), pkg.source, {
				message: `"${pkg.name}" should show the ${pkg.source} source badge`,
			});
			await expectElementToHaveText(this.detailPackageChannel(pkg.name), pkg.channel, {
				message: `"${pkg.name}" should show the ${pkg.channel} channel`,
			});
		}
	}

	/** The open environment's package list is empty and invites adding packages. */
	async verifyPackageListEmpty(): Promise<void> {
		const empty = this.environmentDetailEmpty();
		await expectElementToBeVisible(empty, {
			message: "An environment with no packages should show the empty state",
		});
		await expectElementToContainText(empty, environmentsData.packageDetail.emptyTitle, {
			message: "The empty state should say no packages are installed",
		});
		await expectElementToContainText(empty, environmentsData.packageDetail.emptyDescription, {
			message: "The empty state should explain how to add packages",
		});
	}

	/** An environment with no installed packages shows the no-packages state. */
	async verifyNoPackagesInstalled(environmentName: string): Promise<void> {
		await this.openEnvironment(environmentName);
		await this.verifyPackageListEmpty();
	}

	/** Filters the open environment's package table by package name. */
	async searchInstalledPackages(query: string): Promise<void> {
		await fill(this.environmentDetailSearch(), query);
	}

	/** Only `visibleName` matches the package filter; the other rows are hidden. */
	async verifyPackageFilter(visibleName: string, hiddenNames: readonly string[]): Promise<void> {
		await expectElementToBeVisible(this.detailPackageRow(visibleName), {
			message: `The package filter should keep "${visibleName}" visible`,
		});
		for (const name of hiddenNames) {
			await expectElementToBeHidden(this.detailPackageRow(name), {
				message: `The package filter should hide "${name}"`,
			});
		}
	}

	/** The package table's filtered-empty state names the active search query. */
	async verifyNoPackagesMatch(query: string): Promise<void> {
		const empty = this.environmentDetailEmpty();
		await expectElementToBeVisible(empty, {
			message: `Searching installed packages for "${query}" should show the empty state`,
		});
		await expectElementToContainText(empty, environmentsData.packageDetail.noMatchTitle, {
			message: "The empty state should say no packages match",
		});
		await expectElementToContainText(empty, `Nothing matches “${query}”.`, {
			message: "The empty state should name the search that matched nothing",
		});
	}

	/** Clears the package table's search through the empty state's button. */
	async clearPackageFilters(): Promise<void> {
		await click(this.clearPackageFiltersButton());
		await expectElementValueToBeEmpty(this.environmentDetailSearch(), {
			message: "Clear filters should empty the package search field",
		});
	}

	/** The open environment lists each named package. */
	async verifyPackagesListed(packageNames: readonly string[]): Promise<void> {
		for (const name of packageNames) {
			await expectElementToBeVisible(this.detailPackageRow(name), {
				message: `The environment should list the installed package "${name}"`,
			});
		}
	}

	/** Searches the Add Package dialog's selected channels. */
	async searchAvailablePackages(query: string): Promise<void> {
		await fill(this.addPackageSearch(), query);
	}

	/** The Add Package search shows its empty state for a query with no matches. */
	async verifyNoAvailablePackages(query: string): Promise<void> {
		const empty = this.addPackageSearchEmpty();
		await expectElementToBeVisible(empty, {
			message: `Searching available packages for "${query}" should show the empty state`,
			timeout: environmentsData.packageTimeoutMs,
		});
		await expectElementToContainText(empty, `No results for “${query}”`, {
			message: "The search empty state should name the query",
		});
		await expectElementToContainText(
			empty,
			environmentsData.packageDetail.addSearchNoMatchDescription,
			{ message: "The search empty state should suggest checking the spelling" },
		);
	}

	/** An installed package stays listed in Add Package but cannot be selected again. */
	async verifyInstalledPackageLocked(packageName: string): Promise<void> {
		const row = this.addPackageRow(packageName);
		await expectElementToBeVisible(row, {
			message: `Search should list the installed package "${packageName}"`,
			timeout: environmentsData.packageTimeoutMs,
		});
		const badge = this.addPackageRowInstalledBadge(packageName);
		await expectElementToBeVisible(badge, {
			message: `"${packageName}" should show its installed badge`,
		});
		await expectElementToContainText(badge, environmentsData.packageDetail.installedBadgeLabel, {
			message: "The badge should say Installed",
		});
		await expectElementToBeDisabled(this.addPackageRowCheckbox(packageName), {
			message: `The checkbox for installed "${packageName}" should be disabled`,
		});
	}

	/** Opens a package's Remove confirmation from its row action menu. */
	async openRemovePackageDialog(packageName: string): Promise<void> {
		await click(this.detailPackageActions(packageName));
		await click(this.removePackageMenuItem());
		await expectElementToBeVisible(
			this.removePackageDialog(),
			`Remove should open the confirmation dialog for "${packageName}"`,
		);
		await expectElementToContainText(this.removePackageDialog(), `Remove ${packageName}?`, {
			message: `The confirmation should ask about removing "${packageName}"`,
		});
	}

	/** Cancel closes the Remove confirmation without removing the package. */
	async cancelRemovePackageDialog(): Promise<void> {
		await click(this.removePackageCancel());
		await expectElementToBeHidden(
			this.removePackageDialog(),
			"Cancel should close the remove confirmation",
		);
	}

	/**
	 * Watches the sandbox's `conda-meta` records for the whole window a bridge
	 * uninstall could take and fails the instant the package disappears. A row
	 * that merely stays on screen proves nothing, since a wrongly submitted
	 * removal lands asynchronously; the on-disk record is the settled outcome.
	 */
	async verifyPackageRemovalCancelled(environmentName: string, packageName: string): Promise<void> {
		const metaDir = path.join(this.sandbox.envsDir, environmentName, "conda-meta");
		const deadline = Date.now() + environmentsData.removeCancelTimeoutMs;
		await expect(async () => {
			const names = await this.packageNamesInMeta(metaDir);
			if (!names.includes(packageName)) {
				throw new Error(`Cancelling the Remove dialog removed "${packageName}"`);
			}
			// The window is only over once the full budget has elapsed with the package present.
			if (Date.now() < deadline) throw new Error("still watching the package registry");
		}).toPass({
			intervals: [250, 500, 1_000],
			timeout: environmentsData.removeCancelTimeoutMs + 5_000,
		});
	}

	/** The `name` field of each conda-meta record in the given environment. */
	private async packageNamesInMeta(metaDir: string): Promise<string[]> {
		const entries = await readdir(metaDir);
		const records = await Promise.all(
			entries
				.filter((entry) => entry.endsWith(".json"))
				.map(async (entry) => {
					const record = JSON.parse(await readFile(path.join(metaDir, entry), "utf8")) as {
						name?: unknown;
					};
					return typeof record.name === "string" ? record.name : null;
				}),
		);
		return records.filter((name): name is string => name !== null);
	}

	/** Checks an installed package's row checkbox for a bulk action. */
	async selectPackageForRemoval(packageName: string): Promise<void> {
		const checkbox = this.detailPackageCheckbox(packageName);
		await click(checkbox);
		await expectElementToBeChecked(checkbox, {
			message: `Selecting "${packageName}" should check its checkbox`,
		});
	}

	/** The bulk bar reports how many packages are selected. */
	async verifyBulkSelectionCount(count: number): Promise<void> {
		await expectElementToContainText(this.bulkBar(), `${count} selected`, {
			message: `The bulk bar should report ${count} selected packages`,
		});
	}

	/** Opens the bulk Remove confirmation and verifies it lists the selected packages. */
	async openBulkRemoveDialog(packageNames: readonly string[]): Promise<void> {
		await click(this.bulkRemoveButton());
		const dialog = this.bulkRemoveDialog();
		await expectElementToBeVisible(dialog, "Remove should open the bulk confirmation dialog");
		const count = packageNames.length;
		await expectElementToContainText(
			dialog,
			`Remove ${count} ${count === 1 ? "package" : "packages"}?`,
			{ message: "The bulk confirmation should title the removal count" },
		);
		for (const name of packageNames) {
			await expectElementToBeVisible(dialog.getByText(name, { exact: true }), {
				message: `The bulk confirmation should list "${name}"`,
			});
		}
	}

	/** Confirms the bulk removal and waits for every selected package row to disappear. */
	async confirmBulkRemove(packageNames: readonly string[]): Promise<void> {
		await click(this.bulkRemoveConfirm());
		await expectElementToBeHidden(this.bulkRemoveDialog(), {
			message: "The bulk remove dialog should close when the transaction finishes",
			timeout: environmentsData.packageTimeoutMs,
		});
		for (const name of packageNames) {
			await expectElementToBeHidden(this.detailPackageRow(name), {
				message: `Bulk removal should remove "${name}" from the environment`,
				timeout: environmentsData.packageTimeoutMs,
			});
		}
	}

	/** Opens an environment and verifies an installed package is offered an update. */
	async verifyUpdateAvailable(
		environmentName: string,
		packageName: string,
		installedVersion: string,
	): Promise<void> {
		await this.openEnvironment(environmentName);
		const row = this.detailPackageRow(packageName);
		await expectElementToBeVisible(row, {
			message: `"${environmentName}" should list the installed package "${packageName}"`,
		});
		await expectElementToContainText(row, installedVersion, {
			message: `"${packageName}" should show the installed version ${installedVersion}`,
		});
		// Both the badge and the header count wait on the bridge's repodata lookup.
		await expectElementToBeVisible(this.detailPackageUpgradeBadge(packageName), {
			message: `"${packageName}" should show an update-available badge`,
			timeout: environmentsData.packageTimeoutMs,
		});
		const updateAll = this.environmentDetailUpdateAll();
		await expectElementToBeVisible(updateAll, {
			message: "The detail header should offer Update for the upgradable package",
			timeout: environmentsData.packageTimeoutMs,
		});
		await expectElementToContainText(updateAll, "Update 1 package", {
			message: "The update action should count the one upgradable package",
			timeout: environmentsData.packageTimeoutMs,
		});
	}

	/** Opens the update confirmation and waits for its dependency preview to resolve. */
	async openUpdateDialog(
		packageName: string,
		installedVersion: string,
		targetVersion: string,
	): Promise<void> {
		await click(this.environmentDetailUpdateAll());
		await this.verifyUpdateDialog(packageName, installedVersion, targetVersion);
	}

	/** Opens the update dialog from a package row's Update… action. */
	async openRowUpdateDialog(
		packageName: string,
		installedVersion: string,
		targetVersion: string,
	): Promise<void> {
		// Update… stays disabled until the repodata check marks this row upgradable.
		await expectElementToBeVisible(this.detailPackageUpgradeBadge(packageName), {
			message: `"${packageName}" should show an update badge before opening Update…`,
			timeout: environmentsData.packageTimeoutMs,
		});
		await click(this.detailPackageActions(packageName));
		await click(getLocatorByRole("menuitem", { name: /^Update…$/ }));
		await this.verifyUpdateDialog(packageName, installedVersion, targetVersion);
	}

	private async verifyUpdateDialog(
		packageName: string,
		installedVersion: string,
		targetVersion: string,
	): Promise<void> {
		const dialog = this.updateDialog();
		await expectElementToBeVisible(dialog, "Update should open the update confirmation dialog");
		await expectElementToContainText(dialog, "Update 1 package", {
			message: "The update dialog should title the single-package update",
		});
		const row = dialog.getByRole("row").filter({ hasText: packageName });
		await expectElementToBeVisible(row, {
			message: `The update dialog should list "${packageName}"`,
		});
		await expectElementToContainText(row, installedVersion, {
			message: `The update dialog should show the installed version ${installedVersion}`,
		});
		await expectElementToContainText(row, targetVersion, {
			message: `The update dialog should show the available version ${targetVersion}`,
		});
		await expectElementToBeVisible(this.updatePreview(), {
			message: "The update dialog should show its resolved dependency preview",
			timeout: environmentsData.packageTimeoutMs,
		});
		await expectElementToBeEnabled(this.updateConfirm(), {
			message: "Update should enable once the preview resolves without errors",
		});
	}

	/** Row Update… is disabled when the package has no newer version. */
	async verifyRowUpdateDisabled(packageName: string): Promise<void> {
		// The header action shows "Checking for updates…" until the repodata lookup settles, then
		// disappears when nothing is upgradable; an error would leave the check-error card shown.
		await expectElementToBeHidden(this.environmentDetailUpdateAll(), {
			message: `The update check for "${packageName}" should finish before asserting Update… is disabled`,
			timeout: environmentsData.packageTimeoutMs,
		});
		await expectElementToBeHidden(
			getLocatorByTestId("environments-conda-detail-update-check-error"),
			{ message: "The update check should not fail before asserting an up-to-date package" },
		);
		await click(this.detailPackageActions(packageName));
		const item = getLocatorByRole("menuitem", { name: /^Update…$/ });
		await expectElementToBeVisible(item, {
			message: "The row actions menu should offer Update…",
		});
		await expectElementToBeDisabled(item, {
			message: `Update… should be disabled for up-to-date "${packageName}"`,
		});
		await pressPageKeyboard("Escape");
	}

	/** The detail view menu's updatable-only filter hides packages with no update. */
	async filterPackagesWithUpdates(updatableName: string, nonUpdatableName: string): Promise<void> {
		await expectElementToBeVisible(this.detailPackageUpgradeBadge(updatableName), {
			message: `"${updatableName}" should show an update-available badge before filtering`,
			timeout: environmentsData.packageTimeoutMs,
		});
		await expectElementToBeVisible(this.detailPackageRow(nonUpdatableName), {
			message: `"${nonUpdatableName}" should be listed before applying the updatable-only filter`,
		});
		await click(this.detailViewMenu());
		const filter = getLocatorByRole("menuitemcheckbox", {
			name: "Only packages with updates",
		});
		await expectElementToBeVisible(filter, {
			message: "The view menu should offer the updatable-only filter",
		});
		await click(filter);
		await pressPageKeyboard("Escape");
		await expectElementToBeVisible(this.detailPackageRow(updatableName), {
			message: `The updatable-only filter should keep "${updatableName}" visible`,
		});
		await expectElementToBeHidden(this.detailPackageRow(nonUpdatableName), {
			message: `The updatable-only filter should hide "${nonUpdatableName}"`,
		});
	}

	/** Confirms the update; the dialog closes and the background transaction continues. */
	async confirmUpdate(): Promise<void> {
		await click(this.updateConfirm());
		await expectElementToBeHidden(
			this.updateDialog(),
			"Confirming the update should close the dialog",
		);
	}

	/** The update finished: the package shows the target version and no update remains. */
	async verifyPackageUpdated(packageName: string, targetVersion: string): Promise<void> {
		const row = this.detailPackageRow(packageName);
		await expectElementToContainText(row, targetVersion, {
			message: `"${packageName}" should show version ${targetVersion} after updating`,
			timeout: environmentsData.packageTimeoutMs,
		});
		await expectElementToBeHidden(this.detailPackageUpgradeBadge(packageName), {
			message: `"${packageName}" should stop showing the update-available badge`,
			timeout: environmentsData.packageTimeoutMs,
		});
		await expectElementToBeHidden(this.environmentDetailUpdateAll(), {
			message: "The detail header should stop offering Update once the package is current",
			timeout: environmentsData.packageTimeoutMs,
		});
	}

	/** Filters the list by environment name or prefix. */
	async searchEnvironments(query: string): Promise<void> {
		await fill(this.searchInput(), query);
	}

	/** The visible environment names after filtering, in render order. */
	async verifySearchResults(names: readonly string[]): Promise<void> {
		await expectElementToHaveText(this.environmentNames(), [...names], {
			message: `Search should list ${names.join(", ")}`,
		});
	}

	/** The filtered-empty state, including the copy that explains why the list is empty. */
	async verifySearchEmptyState(): Promise<void> {
		await expectElementToBeVisible(
			this.filteredEmptyState(),
			"Search should show the filtered empty state",
		);
		await expectElementToContainText(
			this.filteredEmptyState(),
			environmentsData.search.emptyTitle,
			{ message: "The empty state should say no environments match" },
		);
		await expectElementToContainText(
			this.filteredEmptyState(),
			environmentsData.search.emptyDescription,
			{ message: "The empty state should suggest a different name or location" },
		);
	}

	/** Clears the search through the empty state's button and verifies the field resets. */
	async clearSearchWithEmptyStateButton(): Promise<void> {
		await click(this.clearSearchButton());
		await expectElementValueToBeEmpty(this.searchInput(), {
			message: "Clear search should empty the search field",
		});
	}

	/** Clears the search through the field's native clear icon. */
	async clearSearchWithCrossIcon(): Promise<void> {
		const box = await this.searchInput().boundingBox();
		// The clear icon is browser chrome with no DOM node to locate, so click its
		// position at the field's trailing edge.
		await click(this.searchInput(), {
			position: { x: (box?.width ?? 160) - 16, y: (box?.height ?? 28) / 2 },
		});
		await expectElementValueToBeEmpty(this.searchInput(), {
			message: "The search field's clear icon should empty the search",
		});
	}

	/** The names matching `namePattern`, in the order the panel renders their rows. */
	async verifyEnvironmentOrder(names: readonly string[], namePattern: RegExp): Promise<void> {
		await expectElementToHaveText(this.matchingEnvironmentNames(namePattern), [...names], {
			message: `The environments matching ${namePattern} should be ordered as ${names.join(", ")}`,
		});
	}

	/** Chooses the list's sort field from its toolbar menu. */
	async sortEnvironmentsBy(field: SortFieldLabel): Promise<void> {
		await click(this.sortMenu());
		await click(this.sortByMenuItem());
		await click(this.sortOption(field));
		await this.closeSortMenu();
	}

	/** Chooses the list's sort direction from its toolbar menu. */
	async setEnvironmentSortOrder(direction: SortDirectionLabel): Promise<void> {
		await click(this.sortMenu());
		await click(this.orderMenuItem());
		await click(this.sortOption(direction));
		await this.closeSortMenu();
	}

	/** Closes the toolbar menu if a test left it open, so Settings can be dismissed. */
	async dismissSortMenuIfOpen(): Promise<void> {
		// Probe only: no sort menu is open.
		if (!(await this.sortByMenuItem().isVisible())) return;
		await this.closeSortMenu();
	}

	private async closeSortMenu(): Promise<void> {
		// The first Escape closes the open submenu, the second the menu itself.
		await pressPageKeyboard("Escape");
		await pressPageKeyboard("Escape");
		await expectElementToBeHidden(this.sortByMenuItem(), "The sort menu should close");
	}

	/**
	 * Opens the panel's "New environment" menu and its Create new item. Waits for the location to
	 * arrive from the real bridge's `conda.info`, the one field the popup cannot render without.
	 */
	async openCreateDialog(): Promise<void> {
		await click(this.newEnvironmentMenu());
		await click(this.createMenuItem());
		await expectElementToBeVisible(
			this.createDialog(),
			"Create new should open the Create environment popup",
		);
		await expectElementValueNotToBeEmpty(this.createLocationInput(), {
			message: "The popup should fill its location from conda",
		});
	}

	/** The location dropdown offers the worker's sandbox directory, from the real `conda.info`. */
	async verifySandboxLocationIsOffered(): Promise<void> {
		await click(this.createLocationInput());
		const option = this.sandboxLocationOption();
		await expectElementToBeVisible(
			option,
			`The location list should offer "${this.sandbox.envsDir}"`,
		);
		// Leave the popup's own state as it found it: an open list would swallow the
		// next click on Cancel.
		await pressPageKeyboard("Escape");
		await expectElementToBeHidden(option, "Escape should close the location list");
	}

	/** Points the popup at the worker's sandbox so prefix checks never touch the host's conda. */
	async selectSandboxLocation(): Promise<void> {
		await click(this.createLocationInput());
		const option = this.sandboxLocationOption();
		await click(option);
		await expectElementToHaveValue(this.createLocationInput(), this.sandbox.envsDir, {
			message: "Picking the sandbox directory should set the location",
		});
	}

	/** The seeded environment already occupies the prefix the typed name would create. */
	async verifySeededNameIsRejected(): Promise<void> {
		const prefix = path.join(this.sandbox.envsDir, environmentsData.seededEnvName);
		await this.selectSandboxLocation();
		await fill(this.createNameInput(), environmentsData.seededEnvName);
		await expectElementToContainText(
			this.createPrefixError(),
			`An environment already exists at ${prefix}.`,
			{ message: "The popup should report the seeded environment at the target prefix" },
		);
		await expectElementToBeDisabled(this.createSubmit(), {
			message: "Create should stay disabled when the prefix holds an environment",
		});
	}

	/** conda keeps `base` for its own root environment; the real prefix check knows that. */
	async verifyReservedNameIsRejected(): Promise<void> {
		const name = environmentsData.reservedEnvName;
		await this.selectSandboxLocation();
		await fill(this.createNameInput(), name);
		await expectElementToContainText(this.createPrefixError(), `"${name}" is reserved by conda.`, {
			message: `The popup should refuse conda's reserved name "${name}"`,
		});
		await expectElementToBeDisabled(this.createSubmit(), {
			message: "Create should stay disabled for a reserved name",
		});
	}

	/** A free name in the sandbox passes the real prefix check, the only gate on Create. */
	async verifyFreeNameIsCreatable(): Promise<void> {
		await this.selectSandboxLocation();
		await fill(this.createNameInput(), environmentsData.freeEnvName);
		await expectElementToBeEnabled(this.createSubmit(), {
			message: "Create should enable once the free name's prefix checks out",
		});
	}

	/** Creates an empty environment in the sandbox through the real bridge. */
	async createEnvironment(name: string): Promise<void> {
		await this.selectSandboxLocation();
		await fill(this.createNameInput(), name);
		await expectElementToBeEnabled(this.createSubmit(), {
			message: `Create should enable for the free name "${name}"`,
		});
		await click(this.createSubmit());
		await expectElementToContainText(this.createSuccess(), `${name} was created.`, {
			message: `Creating "${name}" should finish successfully`,
			// The real bridge solves and applies the create before the success text renders.
			timeout: environmentsData.createTimeoutMs,
		});
	}

	/** Creates an empty environment through the popup and closes it. */
	async createEmptyEnvironment(name: string): Promise<void> {
		await this.openCreateDialog();
		await this.createEnvironment(name);
		await this.cancelCreateDialog();
	}

	/** Checks a package in the create dialog's package table and verifies it is selected. */
	async selectCreatePackage(packageName: string): Promise<void> {
		const checkbox = this.createPackageCheckbox(packageName);
		await expectElementToBeVisible(checkbox, {
			message: `The create dialog should list "${packageName}" in the selected channel`,
			timeout: environmentsData.packageTimeoutMs,
		});
		await click(checkbox);
		await expectElementToBeChecked(checkbox, {
			message: `Selecting "${packageName}" should check its row checkbox`,
		});
		await expectElementToBeVisible(this.createSelectedItem(packageName), {
			message: `"${packageName}" should appear in the selected packages pane`,
		});
	}

	/** Removes a selected package through the create dialog's selected-packages pane. */
	async removeSelectedCreatePackage(packageName: string): Promise<void> {
		const item = this.createSelectedItem(packageName);
		await click(item.getByRole("button", { name: `Remove ${packageName}` }));
		await expectElementToBeHidden(item, {
			message: `Removing "${packageName}" should drop it from the selected packages pane`,
		});
		await expectElementToBeHidden(this.createSelectedList(), {
			message: "Removing the last package should hide the selected packages pane",
		});
		await expectElementNotToBeChecked(this.createPackageCheckbox(packageName), {
			message: `Removing "${packageName}" should uncheck its row`,
		});
	}

	/** Emits an install link through the app's deep-link channel. */
	async sendInstallLink(params: { packageName?: string; version?: string }): Promise<void> {
		const url = new URL("kilo-desktop://packages/install");
		if (params.packageName) url.searchParams.set("package", params.packageName);
		if (params.version) url.searchParams.set("version", params.version);
		url.searchParams.set("source", "dot-org");
		// Electron delivers custom-protocol URLs as an app `open-url` event on macOS.
		await this.electronApp.evaluate(({ app }, deepLink) => {
			app.emit("open-url", { preventDefault: () => undefined }, deepLink);
		}, url.toString());
	}

	/** Opens an install link's dialog through the app's deep-link channel. */
	async openInstallLink(params: { packageName: string; version?: string }): Promise<void> {
		await this.sendInstallLink(params);
		// The install-link hook mounts only once Kilo sign-in and conda readiness resolve, so use
		// the page's settled budget instead of the dialog assertion's default timeout.
		await this.waitForEnvironmentsLoaded();
		await expectElementToBeVisible(
			this.installLinkDialog(),
			`Opening the install link for "${params.packageName}" should show its dialog`,
		);
	}

	/** An install link missing its package shows the invalid-link toast, not the dialog. */
	async verifyInvalidInstallLinkToast(): Promise<void> {
		await expectElementToBeVisible(
			getLocatorByText(environmentsData.installLink.invalidMessage, { exact: true }),
			{
				message: "An invalid install link should show an error toast",
				timeout: environmentsData.settledTimeoutMs,
			},
		);
		await expectElementToBeHidden(
			this.installLinkDialog(),
			"An invalid install link should not open the install dialog",
		);
	}

	/** The install link dialog opens on its target step with the linked package pinned. */
	async verifyInstallLinkTargetStep(packageSpec: string): Promise<void> {
		await expectElementToHaveAttribute(this.installLinkDialog(), "data-step", "target", {
			message: "A link without a channel should go straight to choosing an environment",
		});
		await expectElementToContainText(this.installLinkDialog(), `Install ${packageSpec}`, {
			message: `The install link dialog should title the linked package ${packageSpec}`,
		});
	}

	/** Filters the linked package's target environment list. */
	async searchInstallLinkEnvironments(query: string): Promise<void> {
		await fill(this.installLinkSearch(), query);
	}

	/** Verifies the target list narrows to the named environment and its search empty state. */
	async verifyInstallLinkEnvironmentFilter(environmentName: string, query: string): Promise<void> {
		await expectElementToBeVisible(this.installLinkEnv(environmentName), {
			message: `The target list should show the environment "${environmentName}"`,
		});
		await expectElementToBeHidden(this.installLinkEnv(environmentsData.seededEnvName), {
			message: "The target list should hide environments that do not match the filter",
		});
		await fill(this.installLinkSearch(), environmentsData.installLink.searchNoMatchQuery);
		await expectElementToBeVisible(this.installLinkEmpty(), {
			message: "A target search with no matches should show the empty state",
		});
		await expectElementToContainText(
			this.installLinkEmpty(),
			`No environments match “${environmentsData.installLink.searchNoMatchQuery}”.`,
			{ message: "The target empty state should name the search that matched nothing" },
		);
		await fill(this.installLinkSearch(), query);
	}

	/** Chooses an existing environment to install the linked package into. */
	async chooseInstallLinkEnvironment(environmentName: string, packageName: string): Promise<void> {
		await click(this.installLinkEnv(environmentName));
		await expectElementToBeVisible(
			this.addPackageDialog(),
			`Choosing "${environmentName}" should open Add packages with the linked package preselected`,
		);
		await expectElementToBeVisible(this.addPackageSelectedItem(packageName), {
			message: "The linked package should be preselected in Add packages",
		});
	}

	/** Installs the linked package already preselected in the Add Package dialog. */
	async installPreselectedPackage(packageName: string): Promise<void> {
		await expectElementToBeVisible(this.addPackageSelectedItem(packageName), {
			message: `"${packageName}" should stay selected for the install`,
		});
		await expectElementToBeEnabled(this.addPackageInstall(), {
			message: "Install should enable once the linked package's preview resolves",
			timeout: environmentsData.packageTimeoutMs,
		});
		await click(this.addPackageInstall());
	}

	/** Chooses the install link's "Create new environment" target. */
	async chooseInstallLinkNewEnvironment(packageName: string): Promise<void> {
		await click(getLocatorByTestId("environments-install-link-new-env"));
		await expectElementToBeVisible(
			this.createDialog(),
			"Create new environment from an install link should open the Create dialog",
		);
		await expectElementValueNotToBeEmpty(this.createLocationInput(), {
			message: "Create new environment from an install link should fill its location from conda",
		});
		await expectElementToBeVisible(this.createSelectedItem(packageName), {
			message: "The linked package should be preselected in Create environment",
		});
	}

	/** Closing the link's Create dialog opens the newly created environment's detail. */
	async closeCreateDialogFromInstallLink(): Promise<void> {
		await click(this.createCancelButton());
		await expectElementToBeHidden(this.createDialog(), "Closing the Create dialog should close it");
		await expectElementToBeVisible(this.environmentDetail(), {
			message: "A created environment from an install link should open its detail",
			timeout: environmentsData.createTimeoutMs,
		});
		await expectElementToBeVisible(
			this.environmentDetailPackages().or(this.environmentDetailEmpty()),
			{
				message: "The created environment's package list should finish loading",
				timeout: environmentsData.packageTimeoutMs,
			},
		);
	}

	/** Cancels the install link flow without installing or creating anything. */
	async cancelInstallLink(): Promise<void> {
		await click(this.installLinkCancel());
		await expectElementToBeHidden(
			this.installLinkDialog(),
			"Cancel should close the install link dialog",
		);
	}

	/**
	 * The create dialog's first package page must render within `budgetMs` of opening the dialog.
	 * The dialog's package search starts when it mounts, so the clock starts right before choosing
	 * "Create new" (opening the New environment menu beforehand is unrelated dropdown latency and
	 * is not charged to the budget). One deadline spans the dialog appearing and the row showing,
	 * and an exhausted budget fails even when the row is already visible, so a slow load cannot
	 * slip past a fresh timeout.
	 */
	async verifyCreatePackageListLoadsWithin(packageName: string, budgetMs: number): Promise<void> {
		await click(this.newEnvironmentMenu());
		const deadline = Date.now() + budgetMs;
		const remaining = () => {
			const left = deadline - Date.now();
			if (left <= 0) {
				throw new Error(`The first package page did not load within the ${budgetMs}ms budget`);
			}
			return left;
		};
		await click(this.createMenuItem());
		await expectElementToBeVisible(this.createDialog(), {
			message: "Create new should open the Create environment popup",
			timeout: remaining(),
		});
		await expectElementToBeVisible(this.createPackageRow(packageName), {
			message: `The first package page should load within ${budgetMs}ms of opening the dialog`,
			timeout: remaining(),
		});
	}

	async cancelCreateDialog(): Promise<void> {
		await click(this.createCancelButton());
		await expectElementToBeHidden(this.createDialog(), "Cancel should close the popup");
		await expectElementToBeVisible(
			this.controls(),
			"The environments panel should be back after closing the popup",
		);
	}

	/**
	 * Closes the popup when a test leaves it open, so the next test starts at the panel. The footer
	 * Cancel is disabled while a create is pending, so this uses the dialog's enabled Close button:
	 * it calls `handleOpenChange`, which moves a pending create to the background.
	 */
	async dismissCreateDialogIfOpen(): Promise<void> {
		// Probe only: skip cleanup when no popup is open.
		if (!(await this.createDialog().isVisible())) return;
		await click(this.createDialog().getByRole("button", { name: "Close" }));
		await expectElementToBeHidden(this.createDialog(), "The popup should close between tests");
	}

	/**
	 * Closes the Clone dialog when a test leaves it open, so the next test starts at the panel. The
	 * footer Cancel is disabled while a clone job is pending (which is exactly what a stuck clone
	 * looks like), so this uses the Close button, which stays enabled.
	 */
	async dismissCloneDialogIfOpen(): Promise<void> {
		// Probe only: skip cleanup when no dialog is open.
		if (!(await this.cloneDialog().isVisible())) return;
		await click(this.cloneDialog().getByRole("button", { name: "Close" }));
		await expectElementToBeHidden(
			this.cloneDialog(),
			"The Clone dialog should close between tests",
		);
	}

	/**
	 * Opens Import from file from the New environment menu. Its drop zone,
	 * Browse control, and disabled Import prove the dialog is ready for a file.
	 */
	async openImportDialog(): Promise<void> {
		await click(this.newEnvironmentMenu());
		await click(this.importMenuItem());
		await expectElementToBeVisible(
			this.importDialog(),
			"Import file should open the Import from file dialog",
		);
		await expectElementToBeVisible(
			this.importDropzone(),
			"The dialog should show the file drop zone before a file is selected",
		);
		await expectElementToBeVisible(this.importBrowseButton(), "The drop zone should offer Browse");
		await expectElementToBeDisabled(this.importSubmitButton(), {
			message: "Import should stay disabled until a file is selected",
		});
	}

	/**
	 * Clicks Browse after stubbing Electron's native open dialog in main to
	 * return `filePath` (`null` cancels). The packaged app cannot drive the OS
	 * file chooser, so the stub stands in for it; it is restored when the
	 * environmentsPage fixture tears down.
	 */
	async browseImportFile(filePath: string | null): Promise<void> {
		const before = await this.importPickerCalls();
		await this.electronApp.evaluate(({ dialog }, pickedPath) => {
			type Globals = typeof globalThis & {
				__environmentsImportOriginalShowOpenDialog?: typeof dialog.showOpenDialog;
				__environmentsImportPickerPath?: string | null;
				__environmentsImportPickerCalls?: number;
			};
			const globals = globalThis as Globals;
			globals.__environmentsImportOriginalShowOpenDialog ??= dialog.showOpenDialog;
			globals.__environmentsImportPickerPath = pickedPath;
			(dialog as { showOpenDialog: typeof dialog.showOpenDialog }).showOpenDialog = async () => {
				globals.__environmentsImportPickerCalls =
					(globals.__environmentsImportPickerCalls ?? 0) + 1;
				const selectedPath = globals.__environmentsImportPickerPath ?? null;
				return selectedPath
					? { canceled: false, filePaths: [selectedPath], bookmarks: [] }
					: { canceled: true, filePaths: [], bookmarks: [] };
			};
		}, filePath);
		await click(this.importBrowseButton());
		await expect
			.poll(() => this.importPickerCalls(), {
				message: "Browse should ask main to open the native file picker",
			})
			.toBeGreaterThan(before);
	}

	private async importPickerCalls(): Promise<number> {
		return this.electronApp.evaluate(() => {
			type Globals = typeof globalThis & { __environmentsImportPickerCalls?: number };
			return (globalThis as Globals).__environmentsImportPickerCalls ?? 0;
		});
	}

	/** Restores Electron's native open dialog after a test stubbed it. */
	async restoreNativeFilePicker(): Promise<void> {
		await this.electronApp.evaluate(({ dialog }) => {
			type Globals = typeof globalThis & {
				__environmentsImportOriginalShowOpenDialog?: typeof dialog.showOpenDialog;
				__environmentsImportPickerPath?: string | null;
				__environmentsImportPickerCalls?: number;
			};
			const globals = globalThis as Globals;
			if (globals.__environmentsImportOriginalShowOpenDialog) {
				(dialog as { showOpenDialog: typeof dialog.showOpenDialog }).showOpenDialog =
					globals.__environmentsImportOriginalShowOpenDialog;
				delete globals.__environmentsImportOriginalShowOpenDialog;
			}
			delete globals.__environmentsImportPickerPath;
			delete globals.__environmentsImportPickerCalls;
		});
	}

	/** The picked file is listed with its YAML preview, policy note and extracted name. */
	async verifyImportFileSelected(options: {
		fileName: string;
		name: string;
		yaml: string;
	}): Promise<void> {
		await expectElementToBeVisible(
			this.importFileDisplay(),
			"The selected environment file should replace the drop zone",
		);
		await expectElementToContainText(this.importFileDisplay(), options.fileName, {
			message: `The file display should name "${options.fileName}"`,
		});
		await expectElementToBeVisible(
			this.importFilePreview(),
			"The dialog should preview the selected YAML file",
		);
		await expectElementToContainText(this.importFilePreview(), options.yaml.trim(), {
			message: "The YAML preview should show the file's contents",
		});
		await expectElementToBeVisible(
			this.importPolicyNote(),
			"The dialog should explain what the organization's package policy does not cover",
		);
		await this.verifyImportName(options.name);
	}

	/** The name override field holds `name`, typically extracted from the file. */
	async verifyImportName(name: string): Promise<void> {
		await expectElementToHaveValue(this.importNameInput(), name, {
			message: `The name override should hold "${name}"`,
		});
	}

	/** Replaces the name extracted from the file with `name`. */
	async setImportName(name: string): Promise<void> {
		await fill(this.importNameInput(), name);
	}

	async submitImport(): Promise<void> {
		await click(this.importSubmitButton());
	}

	async verifyImportValidationError(message: string): Promise<void> {
		await expectElementToBeVisible(this.importDialog().getByText(message, { exact: true }), {
			message: `The dialog should show the validation error "${message}"`,
		});
	}

	/** No file is selected: the drop zone is shown and Import stays disabled. */
	async verifyImportDropzone(): Promise<void> {
		await expectElementToBeVisible(
			this.importDropzone(),
			"The dialog should show the file drop zone when no file is selected",
		);
		await expectElementToBeDisabled(this.importSubmitButton(), {
			message: "Import should stay disabled while no file is selected",
		});
	}

	async removeImportFile(): Promise<void> {
		await click(this.importRemoveFileButton());
		await this.verifyImportDropzone();
	}

	async cancelImportDialog(): Promise<void> {
		await click(this.importCancelButton());
		await expectElementToBeHidden(this.importDialog(), "Cancel should close the import dialog");
	}

	/** The import finished: the dialog closed, its toast cleared, and the environment is listed. */
	async verifyImportSucceeded(name: string): Promise<void> {
		await expectElementToBeHidden(this.importDialog(), {
			message: `Importing "${name}" should close the dialog once the environment is created`,
			timeout: environmentsData.createTimeoutMs,
		});
		await this.assertAndDismissToast(`${name} created`);
		await this.verifyEnvironmentListed(name);
	}

	/** A failed import shows and dismisses its error toast, leaving the file re-staged for a retry. */
	async verifyImportFailed(fileName: string): Promise<void> {
		await expectElementToBeVisible(
			getLocatorByText(`Could not create ${fileName}`, { exact: true }),
			{ message: `A failed import should show a "Could not create ${fileName}" error toast` },
		);
		await expectElementToBeVisible(
			this.importDialog(),
			"A failed import should keep the dialog open for a retry",
		);
		await expectElementToBeEnabled(this.importSubmitButton(), {
			message: "The dialog should re-stage the file so Import can be retried",
		});
		await this.dismissImportErrorToastsIfVisible();
	}

	/** Asserts the titled toast is shown, closes that toast, and asserts it is gone. */
	private async assertAndDismissToast(title: string): Promise<void> {
		await expectElementToBeVisible(this.toastWithTitle(title), {
			message: `The "${title}" toast should be visible`,
		});
		await click(this.toastWithTitle(title).getByRole("button", { name: "Close toast" }));
		await expectElementToHaveCount(this.toastWithTitle(title), 0, {
			message: `The "${title}" toast should be dismissed`,
		});
	}

	/**
	 * Dismisses any failed-job error toast still shown. Those never auto-dismiss and the worker
	 * shares one app, so teardown must clear them regardless of the name in the title. The bounded
	 * wait lets a toast triggered by a failing test render before probing; auto-dismissing success
	 * toasts are never touched.
	 */
	async dismissImportErrorToastsIfVisible(): Promise<void> {
		const errorToast = this.errorToast();
		if (!(await isElementVisible(errorToast, { timeout: 500 }))) return;
		await expectElementToHaveCount(errorToast, 1, {
			message: "A failed import should leave one removable error toast",
		});
		await click(errorToast.getByRole("button", { name: "Close toast" }));
		await expectElementToHaveCount(errorToast, 0, {
			message: "The failed import's error toast should be dismissed",
		});
	}

	/** Closes the dialog when a test leaves it open, so the next test starts at the panel. */
	async dismissImportDialogIfOpen(): Promise<void> {
		// Probe only: skip cleanup when no dialog is open.
		if (!(await this.importDialog().isVisible())) return;
		await click(this.importDialog().getByRole("button", { name: "Close" }));
		await expectElementToBeHidden(
			this.importDialog(),
			"The import dialog should close between tests",
		);
	}

	private async throwIfShown(failure: Locator, reason: string): Promise<void> {
		// Probe only: raise only when the failure state rendered.
		if (await failure.isVisible()) {
			throw new Error(`${reason}: ${await getText(failure)}`);
		}
	}
}
