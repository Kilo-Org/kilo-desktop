import type { UserPluginRecord, PluginState } from "@kilo-desktop/kernel";

export type PluginStatusKind = "active" | "pending" | "attention" | "idle" | "problem";

export interface UserPluginStatus {
	readonly label: string;
	readonly kind: PluginStatusKind;
	/** Why it can't load or start, when it can't. */
	readonly message?: string;
}

/** What the kernel says about a plugin this launch: its state and its errors. */
export interface KernelPluginFacts {
	readonly state?: PluginState;
	readonly errors: readonly string[];
}

/** States in which a plugin isn't running, whichever kernel reports them. */
const NOT_RUNNING: ReadonlySet<PluginState> = new Set(["failed", "unresolved"]);

/**
 * One plugin's facts across main's kernel and this window's. Main never runs
 * a plugin's window code, so a window failure is only visible here: it wins
 * over main's state, and both kernels' errors are kept.
 */
export function mergeKernelFacts(
	main: KernelPluginFacts,
	window: KernelPluginFacts,
): KernelPluginFacts {
	const state =
		window.state && NOT_RUNNING.has(window.state) && !(main.state && NOT_RUNNING.has(main.state))
			? window.state
			: (main.state ?? window.state);
	return {
		...(state ? { state } : {}),
		errors: [...new Set([...main.errors, ...window.errors])],
	};
}

/**
 * A user plugin's status in the user's words. Before its code runs the
 * scanner decides (can it load? is it allowed?); once main loaded it, the
 * kernel's plugin state does, so a plugin that failed to start says so
 * instead of looking fine. Allowing or withdrawing applies from the next
 * launch, which the pending labels say. Approval is a user plugin's only
 * switch (Diagnostics can't turn one off), so it alone decides what loads.
 */
export function userPluginStatus(
	plugin: UserPluginRecord,
	kernel: KernelPluginFacts,
	/** Whether user plugins load at the next launch ("Allow plugins"). */
	userPluginsEnabled: boolean,
): UserPluginStatus {
	// What loads at the next launch: only enabled plugins, and only while user plugins are on.
	const willLoad = userPluginsEnabled && plugin.approved;
	const reason = plugin.message ?? kernel.errors[0];
	const withReason = (status: Omit<UserPluginStatus, "message">): UserPluginStatus =>
		reason ? { ...status, message: reason } : status;

	if (plugin.status === "invalid") return withReason({ label: "Can't load", kind: "problem" });
	if (plugin.status === "failed") return withReason({ label: "Failed to load", kind: "problem" });
	if (!plugin.loaded) {
		return willLoad
			? { label: "Starts after restart", kind: "pending" }
			: { label: "Disabled", kind: "attention" };
	}
	switch (kernel.state) {
		case "failed":
			return withReason({ label: "Failed to start", kind: "problem" });
		case "unresolved":
			return withReason({ label: "Can't start", kind: "problem" });
		case "active":
			return willLoad
				? { label: "Active", kind: "active" }
				: { label: "Stops after restart", kind: "pending" };
		case "resolved":
		case "activating":
			return { label: "Starting", kind: "pending" };
		default:
			return { label: "Stopped", kind: "idle" };
	}
}
