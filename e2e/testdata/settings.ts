export type SettingsSection = {
	id: string;
	title: string;
	/** Behind the Kilo sign-in gate: signed-out profiles see the sign-in card instead of the page header. */
	signInGated?: boolean;
	/**
	 * Root rendered only once the gate lets the user in. Gated pages show their heading in the
	 * gate's loading fallback too, so the heading alone does not prove the page opened.
	 */
	contentTestId?: string;
};

/** The labeled settings categories (`kilo.shell/settings-category`); General sits unlabeled at the top. */
export const SETTINGS_GROUPS = [
	{ id: "ai", label: "AI" },
	// kilo.developer runs behind the `developer` flag, which package:e2e forces on.
	{ id: "developer", label: "Developer" },
] as const;

/**
 * Behind `environments-feature` (forced on by `package:e2e`). Kept out of `SETTINGS_SECTIONS`:
 * opening it starts the conda bridge, so only the environments fixture's conda sandbox opens it.
 */
export const CONDA_ENVIRONMENTS_SECTION: SettingsSection = {
	id: "environments",
	title: "Conda Environments",
	signInGated: true,
	contentTestId: "environments-page",
};

/**
 * Every bundled settings section (`kilo.shell/settings-section`), as origin
 * listed them, except `CONDA_ENVIRONMENTS_SECTION`. Developer → Tools
 * (kilo.developer), Cleanup (kilo.work-sessions' `session-cleanup`), and
 * External AI apps (kilo.core's `external-api-apps-settings`) are flag-gated;
 * `package:e2e` forces all of them on. Notebooks is sign-in gated.
 */
export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
	{ id: "about", title: "About" },
	{ id: "account", title: "Account" },
	{ id: "appearance", title: "Appearance" },
	{ id: "keyboard-shortcuts", title: "Shortcuts" },
	{ id: "tools", title: "Tools", contentTestId: "developer-tools-settings" },
	{
		id: "notebooks",
		title: "Notebooks",
		signInGated: true,
		contentTestId: "notebook-settings",
	},
	{ id: "notifications", title: "Notifications" },
	{ id: "cleanup", title: "Cleanup", contentTestId: "cleanup-settings" },
	{ id: "privacy", title: "Privacy" },
	// kilo.shell's `user-plugins` flag; `package:e2e` forces it on.
	{ id: "user-plugins", title: "Plugins" },
	{ id: "agents", title: "Agents" },
	{ id: "memory", title: "Memory & Instructions" },
	{ id: "models", title: "Models" },
	{ id: "permissions", title: "Permissions" },
	{ id: "kilo-marketplace", title: "Tools & Skills" },
	{ id: "ai-providers", title: "AI Providers" },
	{
		id: "local-model-server",
		title: "Local Model Server",
		contentTestId: "local-model-server-page",
	},
	{ id: "external-ai-apps", title: "External AI apps" },
];
