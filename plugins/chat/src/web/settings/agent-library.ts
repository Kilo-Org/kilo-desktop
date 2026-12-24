import type { Agent } from "@kilocode/sdk/v2/client";

import { accessOf, type AgentAccess } from "./agent-access";

/** One row of the Agents settings page. */
export interface LibraryAgent {
	readonly name: string;
	readonly displayName: string;
	readonly description: string | undefined;
	readonly mode: Agent["mode"];
	/** `provider/model`, when the agent pins one. */
	readonly model: string | undefined;
	readonly color: string | undefined;
	readonly prompt: string | undefined;
	/** Turned off in Kilo Desktop (built-in agents only). */
	readonly disabled: boolean;
	/** What it may change, read from its permission rules. */
	readonly access: AgentAccess;
	/** The paths it may edit, for `some-paths`. */
	readonly paths: readonly string[];
	/** Reasoning effort (`variant`). */
	readonly variant: string | undefined;
	readonly temperature: number | undefined;
	/** Step limit. */
	readonly steps: number | undefined;
	/** Left out of the agent picker. */
	readonly hidden: boolean;
}

export interface AgentLibrary {
	/** The person's own agents (their Kilo config folder). */
	readonly mine: readonly LibraryAgent[];
	/** Published by their Kilo organization. */
	readonly organization: readonly LibraryAgent[];
	/** Come with Kilo; can be duplicated or turned off, not deleted. */
	readonly builtIn: readonly LibraryAgent[];
}

const COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** `code-reviewer` → `Code reviewer`. */
export function prettyAgentName(name: string): string {
	const words = name.split(/[-_\s]+/).filter(Boolean);
	const text = words.join(" ");
	return text ? text.charAt(0).toUpperCase() + text.slice(1) : name;
}

function libraryAgent(agent: Agent, disabled: boolean): LibraryAgent {
	return {
		name: agent.name,
		displayName: agent.displayName ?? prettyAgentName(agent.name),
		description: agent.description ?? undefined,
		mode: agent.mode,
		model: agent.model ? `${agent.model.providerID}/${agent.model.modelID}` : undefined,
		color: agent.color ?? undefined,
		prompt: agent.prompt ?? undefined,
		disabled,
		...accessOf(agent.permission ?? []),
		variant: agent.variant ?? undefined,
		temperature: agent.temperature ?? undefined,
		steps: typeof agent.steps === "number" ? agent.steps : undefined,
		hidden: agent.hidden === true,
	};
}

const byName = (left: LibraryAgent, right: LibraryAgent) =>
	COLLATOR.compare(left.displayName, right.displayName);

/**
 * Kilo's agents grouped for the Agents page. Turning a built-in off or back
 * on takes effect in Kilo's list only once Kilo restarts: agents turned off
 * are added back as disabled, and agents just turned back on are kept as
 * Kilo last listed them, so no row disappears in between.
 */
export function groupAgentLibrary(
	agents: readonly Agent[],
	disabled: readonly string[],
	pending: {
		/** Agents as Kilo last listed them, to show ones it leaves out for now. */
		readonly known: ReadonlyMap<string, Agent>;
		/** Agents just turned back on, which Kilo lists again only once it restarts. */
		readonly enabling: ReadonlySet<string>;
	} = { known: new Map(), enabling: new Set() },
): AgentLibrary {
	// Kilo's hidden internal agents (titles, summaries) stay out; the person's own hidden ones stay listed.
	const visible = agents.filter(
		(agent) =>
			!agent.deprecated && (!agent.hidden || (!agent.native && agent.source !== "organization")),
	);
	const listed = new Set(agents.map((agent) => agent.name));
	const off = new Set(disabled);
	const unlisted = (name: string, isOff: boolean): LibraryAgent => {
		const last = pending.known.get(name);
		if (last) return libraryAgent(last, isOff);
		return {
			name,
			displayName: prettyAgentName(name),
			description: undefined,
			mode: "primary",
			model: undefined,
			color: undefined,
			prompt: undefined,
			disabled: isOff,
			access: "full",
			paths: [],
			variant: undefined,
			temperature: undefined,
			steps: undefined,
			hidden: false,
		};
	};
	// Agents Kilo leaves out for now, in the section they were last listed in (built-in when unknown).
	const pendingAgents = [
		...disabled.filter((name) => !listed.has(name)).map((name) => unlisted(name, true)),
		...[...pending.enabling]
			.filter((name) => !listed.has(name) && !off.has(name))
			.map((name) => unlisted(name, false)),
	];
	const sectionOf = (name: string) => {
		const last = pending.known.get(name);
		if (!last || last.native) return "builtIn";
		return last.source === "organization" ? "organization" : "mine";
	};
	const listedIn = (
		section: string,
		native: boolean | undefined,
		source: string | null | undefined,
	) =>
		section === "builtIn"
			? native
			: !native && (section === "organization") === (source === "organization");
	const group = (section: "mine" | "organization" | "builtIn") =>
		[
			...visible
				.filter((agent) => listedIn(section, agent.native, agent.source))
				.map((agent) => libraryAgent(agent, off.has(agent.name))),
			...pendingAgents.filter((agent) => sectionOf(agent.name) === section),
		].toSorted(byName);
	return { mine: group("mine"), organization: group("organization"), builtIn: group("builtIn") };
}

/** A file-safe agent name from its title, unique among `taken`. */
export function newAgentId(title: string, taken: readonly string[]): string {
	const base =
		title
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "agent";
	const used = new Set(taken);
	if (!used.has(base)) return base;
	let index = 2;
	while (used.has(`${base}-${index}`)) index += 1;
	return `${base}-${index}`;
}
