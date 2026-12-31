/**
 * A fresh environment name per test attempt, so a retry never collides with a
 * prefix left behind by the previous attempt.
 */
export function uniqueEnvironmentName(prefix: string): string {
	return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** YAML for an import file; omit `name` to exercise the name-required failure path. */
export function importEnvironmentYaml(name?: string): string {
	return `${name ? `name: ${name}\n` : ""}dependencies: []\n`;
}

/** The worker's conda sandbox: `envsDir` is conda's first envs directory and holds the seed;
 * `sortEnvsDirs` holds one environment each so name and location sorting disagree;
 * `condarcPath` keeps real creates offline.
 */
export type CondaSandbox = {
	envsDir: string;
	pkgsDir: string;
	condarcPath: string;
	sortEnvsDirs: readonly [string, string, string];
	channelUrl: string;
	secondaryChannelUrl: string;
};

const ENVIRONMENT_NAME_RULE_MESSAGE =
	"Name must start with a letter or digit and contain only letters, digits, '.', '_', or '-'.";

/** Settings → Conda Environments (kilo.environments) copy and the sandbox's environment names. */
export const environmentsData = {
	flagMissingMessage:
		"Settings should list Conda Environments; package:e2e must force the `environments-feature` flag on",
	nameRuleMessage: ENVIRONMENT_NAME_RULE_MESSAGE,
	existingEnvironmentMessage: "An environment already exists",
	/** Seeded on disk in the worker's conda sandbox before the app starts. */
	seededEnvName: "e2e-seeded",
	/** A reserved conda name, checked by the real main-process prefix check. */
	reservedEnvName: "base",
	/** Never created: a free name is all the prefix check needs to unlock Create. */
	freeEnvName: "e2e-ready",
	/** Created by the create-flow spec; the sandbox is fresh for every worker. */
	createdEnvName: "e2e-created",
	/** One environment per extra envs dir, so name and location sorting disagree. */
	sortEnvNames: { alpha: "e2e-sort-alpha", mike: "E2E-SORT-MIKE", zulu: "e2e-sort-zulu" },
	/** Selects the sort fixtures from the full list, without using the search field. */
	sortEnvNamePattern: /e2e-sort-/i,
	/**
	 * `sort-a` < `sort-b` < `sort-c`; by name the all-caps MIKE sits between
	 * alpha and zulu, so the two sort fields produce different orders.
	 */
	sortExpectations: {
		nameAscending: ["e2e-sort-alpha", "E2E-SORT-MIKE", "e2e-sort-zulu"],
		nameDescending: ["e2e-sort-zulu", "E2E-SORT-MIKE", "e2e-sort-alpha"],
		locationAscending: ["e2e-sort-zulu", "e2e-sort-alpha", "E2E-SORT-MIKE"],
	},
	/** The sort toolbar's rendered labels; tests select fields and directions by semantic key. */
	sortLabels: {
		sortBy: "Sort by",
		order: "Order",
		name: "Name",
		location: "Location",
		ascending: "Ascending",
		descending: "Descending",
	},
	/**
	 * Search queries and the empty state's copy. Each query matches only a sandbox
	 * fixture, so host environments cannot change the expected result count.
	 */
	search: {
		/** One-letter query; every listed row's name or prefix must contain it. */
		oneLetterQuery: "l",
		/** Two-letter prefix of the all-caps fixture's name. */
		twoLetterQuery: "mi",
		/** Lowercase query for the all-caps fixture, proving case-insensitive matching. */
		nameQuery: "e2e-sort-mike",
		/** Matches only the sort-b directory in the prefix, not any fixture's name. */
		prefixQuery: "sort-b",
		noMatchQuery: "no-such-environment-xyz",
		emptyTitle: "No environments match",
		emptyDescription: "Try a different name or location.",
		clearLabel: "Clear search",
	},
	/** A real noarch conda package, vendored on the fixture's offline channel. */
	packageActions: {
		packageName: "pybind11-abi",
		packageVersion: "5",
		/** Product channels offered by default; the test deselects them. */
		defaultsChannel: "defaults",
		condaForgeChannel: "conda-forge",
		/** Empty environment the package is installed into. */
		packageEnvName: "e2e-packages-add",
		/** Empty environment the package is installed into before being removed. */
		removeEnvName: "e2e-packages-remove",
		/** Empty environment deleted through its row menu. */
		deleteEnvName: "e2e-delete-me",
		/** Empty environment cloned through its row menu. */
		cloneEnvName: "e2e-clone-me",
		removeLabel: "Remove",
	},
	/** Environment detail package table, search, bulk removal, and update fixtures. */
	packageDetail: {
		/** Seeded environment with mixed package names, versions, channels, and a pip package. */
		envName: "e2e-package-detail",
		packages: [
			{ name: "e2e-alpha", version: "1.0.0", source: "conda", channel: "defaults" },
			{ name: "e2e-beta", version: "2.0.0", source: "conda", channel: "conda-forge" },
			{ name: "e2e-zeta", version: "9.0.0", source: "pip", channel: "pypi" },
			{ name: "pybind11-abi", version: "5", source: "conda", channel: "defaults" },
		],
		searchQuery: "beta",
		searchVisibleName: "e2e-beta",
		noMatchQuery: "no-such-package-xyz",
		emptyTitle: "No packages installed",
		emptyDescription: "Add packages to start using this environment.",
		noMatchTitle: "No packages match",
		clearFiltersLabel: "Clear filters",
		installedBadgeLabel: "Installed",
		addSearchNoMatchQuery: "no-such-available-package-xyz",
		addSearchNoMatchDescription: "Check the spelling.",
		/** Seeded with an older pybind11-abi so the vendored channel offers an update. */
		updateEnvName: "e2e-package-update",
		updateInstalledVersion: "4",
		/** Seeded with two packages for a bulk removal through the real bridge. */
		bulkRemoveEnvName: "e2e-package-bulk-remove",
		bulkRemovePackages: [
			{ name: "pybind11-abi", version: "5", channel: "defaults" },
			{ name: "e2e-alpha", version: "1.0.0", channel: "defaults" },
		],
	},
	/** Edge-case fixtures for list, create, clone, delete, and import flows. */
	edgeFlows: {
		invalidCreateName: "name with space",
		malformedImportName: "e2e-malformed",
		malformedImportFileName: "malformed.yml",
		malformedImportContent: "name: e2e-malformed\ndependencies: [unterminated\n",
		uppercaseImportFileName: "ENVIRONMENT.YML",
		cloneSourcePrefix: "e2e-clone-source",
		clonePackagePrefix: "e2e-clone-packages",
		secondaryChannelPackage: "e2e-secondary",
	},
	/** Environment detail navigation and header actions. */
	detailActions: {
		cloneEnvName: "e2e-detail-clone",
		deleteEnvName: "e2e-detail-delete",
		cloneNamePrefix: "e2e-detail-copy",
	},
	/** Create environment with a selected package. */
	createPackage: {
		envNamePrefix: "e2e-create-pkg",
	},
	/** Anaconda.org install links routed into the environments page. */
	installLink: {
		envName: "e2e-install-link-target",
		createEnvNamePrefix: "e2e-install-link-new",
		searchQuery: "install-link-target",
		searchNoMatchQuery: "no-such-link-env-xyz",
	},
	/**
	 * Assertion budget for the bridge's solver preview and install/remove jobs.
	 * A cold solver or package transaction can exceed Playwright's default
	 * timeout even against the local channel; this is a wait bound, not a sleep.
	 */
	packageTimeoutMs: 180_000,
	/**
	 * A cancelled package removal is watched on disk for the whole window a
	 * bridge uninstall could take: a warm local transaction settles within it.
	 * This is a wait bound, not a sleep.
	 */
	removeCancelTimeoutMs: 30_000,
	/**
	 * The delete job runs through the bridge; its dialog closes before the list
	 * invalidation lands, so allow the transaction to finish before failing.
	 */
	deleteTimeoutMs: 60_000,
	/** The clone job runs through the bridge; the list invalidates once the copy finishes. */
	cloneTimeoutMs: 60_000,
	/** Seeded environment whose conda-meta reports an installed Python. */
	pythonEnvName: "e2e-python",
	pythonVersion: "3.12.7",
	/** Import from file dialog: fixtures, copy, and the errors it reports. */
	importFlow: {
		envNamePrefix: "e2e-imported",
		overrideNamePrefix: "e2e-imported-override",
		fileName: "environment.yml",
		yamlFileName: "environment.yaml",
		invalidFileName: "notes.txt",
		invalidName: "name with space",
		invalidNameMessage: ENVIRONMENT_NAME_RULE_MESSAGE,
		readFailureMessage: "Could not read the selected file. Select it again.",
	},
	/** Product budget for the create dialog's first package page. */
	createPackageListBudgetMs: 2_000,
	/** The real bridge applies an empty create offline; allow for its cold start. */
	createTimeoutMs: 180_000,
	/**
	 * One budget for the whole load: Kilo sign-in (up to 120s on a cold CI Kilo server) plus the
	 * bridge's cold start (the panel waits out 120s before it offers a retry), with margin. Stays
	 * under the 360s test timeout so the shell and settings steps still fit.
	 */
	settledTimeoutMs: 270_000,
	/** The page's warm SLA: once the list has loaded, re-opening the section shows it in 2s. */
	pageLoadBudgetMs: 2_000,
} as const;
