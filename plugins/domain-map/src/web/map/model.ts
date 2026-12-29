import type { DomainObjectSubscriber } from "@kilo-desktop/kernel";

import { DOMAIN_MAP_PLUGIN_ID } from "../../contracts";

export { DOMAIN_MAP_PLUGIN_ID };

/** Where something runs: the main process, or the window showing the map. */
export type MapProcess = "main" | "window";

/** The kernel's own owner id: it runs in every process and holds the window's mirrors. */
export const KERNEL = "kernel";

export interface PluginSummary {
	readonly id: string;
	readonly name: string;
	/** Whether it has a main-process entry, and a window entry. */
	readonly main: boolean;
	readonly web: boolean;
	/** The qualified ids in its manifest `requires`: domain objects and extension points it uses. */
	readonly requires: readonly string[];
}

export interface DomainSummary {
	readonly id: string;
	readonly owner: string;
	readonly home: "main" | "renderer";
	readonly events: readonly string[];
	readonly description?: string;
}

export interface PointSummary {
	readonly id: string;
	readonly owner: string;
	/** Where its contributions are implemented (`any` or `data` when not tied to one). */
	readonly process: string;
}

export interface ContributionSummary {
	/** Qualified: `<plugin>/<local id>`. */
	readonly id: string;
	readonly pointId: string;
	readonly pluginId: string;
}

export interface SubscriptionSummary {
	readonly process: MapProcess;
	readonly domainId: string;
	readonly subscriber: DomainObjectSubscriber;
	readonly state: boolean;
	readonly events: readonly string[];
}

export interface DomainMapInput {
	readonly plugins: readonly PluginSummary[];
	readonly domains: readonly DomainSummary[];
	readonly points: readonly PointSummary[];
	readonly contributions: readonly ContributionSummary[];
	readonly subscriptions?: readonly SubscriptionSummary[];
	/** Excluded from subscription edges so the map's own observer listeners don't draw themselves. */
	readonly selfPluginId?: string;
	readonly isProvided: (domainId: string) => boolean;
	/** Include owned domain object spheres on their owner platforms. Defaults to true. */
	readonly includeDomains?: boolean;
	/** Include live runtime subscriptions and window mirrors. Defaults to `includeDomains`. */
	readonly includeSubscriptions?: boolean;
	/**
	 * Include a node per contribution, except those to the kernel's own points
	 * (commands, telemetry events, flags…) that aren't listening to anything:
	 * there are too many to read. Without nodes, contributions' subscriptions end
	 * on the contributing plugin's platform. Defaults to true.
	 */
	readonly includeContributions?: boolean;
	/** Include every resolved plugin even when it carries no shown domains or extension points. */
	readonly includeAllPlugins?: boolean;
	readonly includeUnprovided: boolean;
	readonly includePoints: boolean;
}

export interface MapDomain extends DomainSummary {
	readonly process: MapProcess;
	readonly provided: boolean;
}

/** A plugin as it runs in one process: where its domain objects, contributions, and points sit. */
export interface MapPlugin {
	readonly key: string;
	readonly pluginId: string;
	readonly process: MapProcess;
	readonly name: string;
}

/**
 * A main domain object's copy in this window: the window's kernel keeps it in
 * step with main and forwards method calls to it, so what uses a main domain
 * object from the window uses this.
 */
export interface MapMirror {
	readonly key: string;
	readonly domainId: string;
}

/** What a plugin contributes to an extension point, on the contributing plugin's platform. */
export interface MapContribution {
	readonly key: string;
	readonly id: string;
	readonly pointId: string;
	readonly pluginId: string;
	readonly process: MapProcess;
	/** Whether it holds at least one live domain object subscription. */
	readonly listening: boolean;
}

/**
 * A live subscription from a domain object (or its window mirror) to the actor
 * listening to it: another domain object, a contribution, or a plugin. State
 * and event subscriptions are separate arcs so each renders in its signal's
 * colour and toggles independently.
 */
export interface MapUse {
	readonly key: string;
	readonly signal: "event" | "state";
	readonly domainId: string;
	/** The domain object, or its mirror when subscribed from the window. */
	readonly source: string;
	readonly targetKind: DomainObjectSubscriber["kind"];
	/** Target actor id: domain object id, contribution key, or plugin id. */
	readonly targetId: string;
	/** Scene node key for the target: domain id, contribution key, or `<process>:<plugin>`. */
	readonly targetKey: string;
	/** Extension point id when `targetKind === "contribution"`. */
	readonly pointId?: string;
	/** Plugin that owns the subscribing actor. */
	readonly user: string;
	readonly process: MapProcess;
	readonly events: readonly string[];
}

/** An extension point, on its owner's platform in the process its contributions run in. */
export interface MapPoint {
	readonly key: string;
	readonly pointId: string;
	readonly owner: string;
	readonly process: MapProcess;
	/** Every plugin contributing to it, whether or not contributions are shown. */
	readonly contributors: readonly string[];
}

/** A contribution plugging into its point. */
export interface MapFeed {
	readonly key: string;
	/** The contribution's key. */
	readonly from: string;
	readonly point: string;
}

export interface DomainMap {
	readonly domains: readonly MapDomain[];
	readonly plugins: readonly MapPlugin[];
	readonly mirrors: readonly MapMirror[];
	readonly contributions: readonly MapContribution[];
	/** How many contributions to the kernel's own points are left out. */
	readonly hiddenContributions: number;
	readonly uses: readonly MapUse[];
	readonly points: readonly MapPoint[];
	readonly feeds: readonly MapFeed[];
}

export const pluginKey = (process: MapProcess, pluginId: string) => `${process}:${pluginId}`;
export const mirrorKey = (domainId: string) => `mirror:${domainId}`;
export const contributionKey = (process: MapProcess, pointId: string, id: string) =>
	`${process}:contrib:${pointId}:${id}`;
const pointKey = (process: MapProcess, pointId: string) => `${process}:point:${pointId}`;

const processOf = (home: "main" | "renderer"): MapProcess => (home === "main" ? "main" : "window");
const byKey = <T extends { readonly key: string }>(a: T, b: T) => a.key.localeCompare(b.key);

/**
 * The map's model, built from live kernel subscriptions: domain objects in
 * their home process on their owner's platform; subscription arcs directly to
 * the listening domain object, contribution node, or plugin platform (through
 * the window mirror when a window actor listens to a main domain object);
 * contributions on the plugin contributing them; and extension points with a
 * feed from each contribution shown.
 */
export function buildDomainMap(input: DomainMapInput): DomainMap {
	const runsIn = new Map<string, { main: boolean; window: boolean }>([
		[KERNEL, { main: true, window: true }],
	]);
	const names = new Map<string, string>([[KERNEL, "Kernel"]]);
	for (const plugin of input.plugins) {
		runsIn.set(plugin.id, { main: plugin.main, window: plugin.web });
		names.set(plugin.id, plugin.name);
	}
	const runs = (pluginId: string, process: MapProcess) =>
		process === "main" ? runsIn.get(pluginId)?.main : runsIn.get(pluginId)?.window;

	const includeDomains = input.includeDomains ?? true;
	const includeSubscriptions = input.includeSubscriptions ?? includeDomains;
	const includeContributions = input.includeContributions ?? true;
	const domains: MapDomain[] = includeDomains
		? input.domains
				.map((domain) => ({
					...domain,
					process: processOf(domain.home),
					provided: input.isProvided(domain.id),
				}))
				.filter((domain) => domain.provided || input.includeUnprovided)
				.sort((a, b) => a.process.localeCompare(b.process) || a.id.localeCompare(b.id))
		: [];
	const byId = new Map(domains.map((domain) => [domain.id, domain]));

	const plugins = new Map<string, MapPlugin>();
	const place = (process: MapProcess, pluginId: string) => {
		const key = pluginKey(process, pluginId);
		if (!plugins.has(key)) {
			plugins.set(key, { key, pluginId, process, name: names.get(pluginId) ?? pluginId });
		}
		return key;
	};
	for (const domain of domains) place(domain.process, domain.owner);

	const usesByKey = new Map<string, MapUse>();
	const contributions = new Map<string, MapContribution>();
	const mirrored = new Set<string>();

	const selfPluginId = input.selfPluginId ?? DOMAIN_MAP_PLUGIN_ID;
	if (includeSubscriptions) {
		for (const { process, domainId, subscriber, state, events } of input.subscriptions ?? []) {
			if (subscriber.pluginId === selfPluginId) continue;
			const domain = byId.get(domainId);
			if (!domain) continue;
			if (domain.process === "window" && process === "main") continue;
			const viaMirror = domain.process === "main" && process === "window";
			if (viaMirror) mirrored.add(domain.id);
			place(process, subscriber.pluginId);

			let targetKey: string;
			if (subscriber.kind === "domain-object") {
				targetKey = subscriber.id;
			} else if (subscriber.kind === "contribution") {
				targetKey = contributionKey(process, subscriber.pointId, subscriber.id);
				if (includeContributions && !contributions.has(targetKey)) {
					contributions.set(targetKey, {
						key: targetKey,
						id: subscriber.id,
						pointId: subscriber.pointId,
						pluginId: subscriber.pluginId,
						process,
						listening: true,
					});
				}
			} else {
				targetKey = pluginKey(process, subscriber.pluginId);
			}

			const base = {
				domainId: domain.id,
				source: viaMirror ? mirrorKey(domain.id) : domain.id,
				targetKind: subscriber.kind,
				targetId: subscriber.id,
				targetKey,
				...(subscriber.kind === "contribution" ? { pointId: subscriber.pointId } : {}),
				user: subscriber.pluginId,
				process,
			};

			if (state) {
				const key = `use:state:${process}:${subscriber.kind}:${targetKey}<${domain.id}`;
				if (!usesByKey.has(key)) {
					usesByKey.set(key, { ...base, key, signal: "state", events: [] });
				}
			}
			if (events.length > 0) {
				const key = `use:event:${process}:${subscriber.kind}:${targetKey}<${domain.id}`;
				const existing = usesByKey.get(key);
				const mergedEvents = existing
					? [...new Set([...existing.events, ...events])].sort()
					: [...new Set(events)].sort();
				usesByKey.set(key, { ...base, key, signal: "event", events: mergedEvents });
			}
		}
		if (mirrored.size > 0) place("window", KERNEL);
	}

	const pointsById = new Map(input.points.map((point) => [point.id, point]));
	const pointProcess = ({ owner, process }: PointSummary): MapProcess => {
		if (process === "renderer") return "window";
		if (process === "main") return "main";
		return runs(owner, "main") ? "main" : "window";
	};
	let hiddenContributions = 0;
	if (includeContributions) {
		// One that listens is already where it runs, which for an `any` point only its subscription tells.
		const placed = new Set([...contributions.values()].map((c) => `${c.pointId}:${c.id}`));
		for (const { id, pointId, pluginId } of input.contributions) {
			const point = pointsById.get(pointId);
			if (!point || placed.has(`${pointId}:${id}`)) continue;
			if (point.owner === KERNEL) {
				hiddenContributions += 1;
				continue;
			}
			const beside = pointProcess(point);
			const process = runs(pluginId, beside) ? beside : beside === "main" ? "window" : "main";
			place(process, pluginId);
			const key = contributionKey(process, pointId, id);
			contributions.set(key, { key, id, pointId, pluginId, process, listening: false });
		}
	}

	const points: MapPoint[] = [];
	const feeds: MapFeed[] = [];
	if (input.includePoints) {
		for (const point of input.points) {
			const process = pointProcess(point);
			place(process, point.owner);
			points.push({
				key: pointKey(process, point.id),
				pointId: point.id,
				owner: point.owner,
				process,
				contributors: [
					...new Set(
						input.contributions.filter((c) => c.pointId === point.id).map((c) => c.pluginId),
					),
				].sort(),
			});
		}
		for (const { key: from, pointId } of contributions.values()) {
			const point = pointsById.get(pointId);
			if (!point) continue;
			const key = pointKey(pointProcess(point), pointId);
			feeds.push({ key: `feed:${from}>${key}`, from, point: key });
		}
	}

	if (input.includeAllPlugins) {
		place("main", KERNEL);
		place("window", KERNEL);
		for (const plugin of input.plugins) {
			if (plugin.main) place("main", plugin.id);
			if (plugin.web) place("window", plugin.id);
		}
	}

	return {
		domains,
		plugins: [...plugins.values()].sort(
			(a, b) =>
				a.process.localeCompare(b.process) ||
				Number(b.pluginId === KERNEL) - Number(a.pluginId === KERNEL) ||
				a.pluginId.localeCompare(b.pluginId),
		),
		mirrors: [...mirrored].sort().map((domainId) => ({ key: mirrorKey(domainId), domainId })),
		contributions: [...contributions.values()].sort(byKey),
		hiddenContributions,
		uses: [...usesByKey.values()].sort(byKey),
		points: points.sort(byKey),
		feeds: feeds.sort(byKey),
	};
}

/** How something a domain object did travels: to matching subscribers beside it, and into this window's mirror and on. */
export interface Delivery {
	readonly direct: MapUse[];
	readonly mirror: MapMirror | null;
	readonly relayed: MapUse[];
}

export type DeliverySignal =
	| { readonly kind: "state" }
	| { readonly kind: "event"; readonly event: string };

function matchesActivity(use: MapUse, activity?: DeliverySignal): boolean {
	if (!activity) return true;
	if (activity.kind === "state") return use.signal === "state";
	return use.signal === "event" && use.events.includes(activity.event);
}

export function deliveryOf(map: DomainMap, domainId: string, activity?: DeliverySignal): Delivery {
	const uses = map.uses.filter(
		(use) => use.domainId === domainId && matchesActivity(use, activity),
	);
	const relayed = uses.filter((use) => use.source !== domainId);
	return {
		direct: uses.filter((use) => use.source === domainId),
		mirror:
			relayed.length > 0
				? (map.mirrors.find((mirror) => mirror.domainId === domainId) ?? null)
				: null,
		relayed,
	};
}

/** Readable label for a subscribing actor. */
export function formatSubscriber(use: Pick<MapUse, "targetKind" | "targetId">): string {
	if (use.targetKind === "domain-object") return use.targetId;
	if (use.targetKind === "contribution") return `${use.targetId} (contribution)`;
	return `${use.targetId} (plugin)`;
}

/** Readable summary of what a subscription listens to (`state` or event names). */
export function formatSignals(use: Pick<MapUse, "signal" | "events">): string {
	if (use.signal === "state") return "state";
	return use.events.length > 0 ? use.events.join(", ") : "none";
}

/** Live subscriptions on a domain object. */
export function subscriptionsOf(map: DomainMap, domainId: string): MapUse[] {
	return map.uses.filter((use) => use.domainId === domainId);
}

/** Unique subscriber labels listening to a domain object. */
export function usersOf(map: DomainMap, domainId: string): string[] {
	return [...new Set(subscriptionsOf(map, domainId).map(formatSubscriber))];
}
