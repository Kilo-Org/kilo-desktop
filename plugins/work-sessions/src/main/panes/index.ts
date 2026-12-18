import { randomUUID } from "node:crypto";

import {
	KernelError,
	type DomainObjectProvider,
	type EntityRef,
	type PluginSdk,
} from "@kilo-desktop/kernel";

import {
	addPane,
	createLayout,
	descriptor,
	findPaneGroup,
	flattenPanes,
	movePaneToGroup,
	parseLayoutJson,
	removePane,
	serializeLayout,
	setActivePane,
} from "@kilo-desktop/pane-layout";

import {
	ARRANGEMENTS,
	EMPTY_WORK_SESSION_PANES,
	Panes,
	WorkSessions,
	paneSchema,
	workSessionPanesSchema,
	type OpenPaneInput,
	type Pane,
	type PaneArrangement,
	type PaneStatus,
	type WorkSessionPanes,
} from "../../contracts/model";
// The point's manifest metadata is model data; only its renderer implementation is UI (a type).
import { PaneKind } from "../../contracts/ui/pane-kind";
import { panesStore } from "../storage/stores";
import { track } from "../telemetry";
import { openerFor } from "../../contracts/model/openers";

export interface PanesOptions {
	readonly createId?: () => string;
}

interface PanePatch {
	readonly title?: string | undefined;
	readonly iconKey?: string | undefined;
	readonly object?: EntityRef | null | undefined;
	readonly metadata?: Record<string, string> | undefined;
	readonly status?: PaneStatus | null | undefined;
}

const BUNDLED_KIND = /^kilo\.([a-z0-9-]+)\/([a-z0-9-]+)$/;

/**
 * A pane kind as origin's `paneType` named it (`<feature>.<tab>`, the agent
 * pane `chat`), so the events continue origin's series; other plugins' kinds
 * are reported as they are.
 */
export function paneTypeOf(kind: string): string {
	if (kind === "kilo.chat/agent") return "chat";
	const bundled = BUNDLED_KIND.exec(kind);
	return bundled ? `${bundled[1]}.${bundled[2]}` : kind;
}

const KNOWN_ARRANGEMENTS: ReadonlySet<string> = new Set(ARRANGEMENTS);
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

interface StoredPanes {
	readonly byWorkSession: Record<string, WorkSessionPanes>;
	/**
	 * Raw persisted entries kept per work session so editing another work
	 * session—or applying non-arrangement updates to this one—preserves
	 * future-version fields (such as an optional arrangement and its
	 * `arrangementData`) on disk.
	 */
	readonly rawByWorkSession: Map<string, unknown>;
}

/**
 * Drops closed or missing pane IDs from a serialized `PaneLayout` so persisted
 * layouts never retain stale references, and clears `layout` when no panes
 * remain. Non-PaneLayout strings (e.g. from another arrangement) pass through
 * unchanged while panes exist.
 */
function pruneLayout(layout: string | null, panes: readonly Pane[]): string | null {
	if (layout === null || panes.length === 0) return null;
	const parsed = parseLayoutJson(layout);
	if (!parsed) return layout;
	const live = new Set(panes.map((pane) => pane.id));
	const stale = flattenPanes(parsed).filter((entry) => !live.has(entry.id));
	if (stale.length === 0) return layout;
	let pruned = parsed;
	for (const entry of stale) pruned = removePane(pruned, entry.id);
	return pruned.groups.length > 0 ? serializeLayout(pruned) : null;
}

function withPrunedLayout(record: WorkSessionPanes): WorkSessionPanes {
	const layout = pruneLayout(record.layout, record.panes);
	return layout === record.layout ? record : { ...record, layout };
}

/**
 * Reads persisted panes per work session so an unknown arrangement (from an
 * optional plugin or another branch) falls back to `"tiles"` without losing
 * the session's open panes, layout, or active pane, and malformed panes or
 * entries never prevent activation or break subsequent writes.
 */
export function readStoredPanes(
	raw: unknown,
	warn: (message: string) => void = () => {},
): StoredPanes {
	if (!isRecord(raw)) {
		if (raw !== undefined) warn("Ignored malformed panes store (expected a record).");
		return { byWorkSession: {}, rawByWorkSession: new Map() };
	}

	const byWorkSession: Record<string, WorkSessionPanes> = {};
	const rawByWorkSession = new Map<string, unknown>();

	for (const [workSessionId, entry] of Object.entries(raw)) {
		if (FORBIDDEN_KEYS.has(workSessionId)) {
			warn(`Skipped unsafe work session key "${workSessionId}" in panes storage.`);
			continue;
		}
		const direct = workSessionPanesSchema.safeParse(entry);
		if (direct.success) {
			const normalized = withPrunedLayout(direct.data);
			byWorkSession[workSessionId] = normalized;
			rawByWorkSession.set(
				workSessionId,
				normalized.layout === direct.data.layout || !isRecord(entry)
					? entry
					: { ...entry, layout: normalized.layout },
			);
			continue;
		}
		if (
			isRecord(entry) &&
			typeof entry.arrangement === "string" &&
			!KNOWN_ARRANGEMENTS.has(entry.arrangement)
		) {
			const fallback = workSessionPanesSchema.safeParse({ ...entry, arrangement: "tiles" });
			if (fallback.success) {
				warn(
					`Work session "${workSessionId}" has unknown pane arrangement ${JSON.stringify(entry.arrangement)}; falling back to "tiles".`,
				);
				const normalized = withPrunedLayout(fallback.data);
				byWorkSession[workSessionId] = normalized;
				rawByWorkSession.set(
					workSessionId,
					normalized.layout === fallback.data.layout
						? entry
						: { ...entry, layout: normalized.layout },
				);
				continue;
			}
		}
		if (!isRecord(entry) || !Array.isArray(entry.panes)) {
			warn(`Skipped malformed panes entry for work session "${workSessionId}".`);
			continue;
		}
		const salvagedPanes: Pane[] = [];
		let droppedPanes = 0;
		for (const candidate of entry.panes) {
			const parsedPane = paneSchema.safeParse(candidate);
			if (parsedPane.success) salvagedPanes.push(parsedPane.data);
			else droppedPanes += 1;
		}
		const arrangement: PaneArrangement =
			typeof entry.arrangement === "string" && KNOWN_ARRANGEMENTS.has(entry.arrangement)
				? (entry.arrangement as PaneArrangement)
				: "tiles";
		const rawActive = typeof entry.activePaneId === "string" ? entry.activePaneId : null;
		const activePaneId =
			rawActive !== null &&
			(droppedPanes === 0 || salvagedPanes.some((pane) => pane.id === rawActive))
				? rawActive
				: droppedPanes > 0
					? (salvagedPanes[0]?.id ?? null)
					: null;
		const layout = pruneLayout(
			typeof entry.layout === "string" ? entry.layout : null,
			salvagedPanes,
		);
		const salvaged = workSessionPanesSchema.safeParse({
			panes: salvagedPanes,
			activePaneId,
			layout,
			arrangement,
		});
		if (!salvaged.success) {
			warn(`Skipped unrecoverable panes entry for work session "${workSessionId}".`);
			continue;
		}
		warn(
			`Normalized malformed panes entry for work session "${workSessionId}"${droppedPanes > 0 ? ` (dropped ${droppedPanes} invalid pane(s))` : ""}.`,
		);
		byWorkSession[workSessionId] = salvaged.data;
		rawByWorkSession.set(workSessionId, salvaged.data);
	}

	return { byWorkSession, rawByWorkSession };
}

const sameRef = (left: EntityRef | undefined, right: EntityRef) =>
	left?.type === right.type && left.id === right.id;

/**
 * The panes of every work session in main: open panes, active pane,
 * serialized layout and arrangement, kept in kv and shared by every window.
 * Opening applies the pane kind's manifest rules (`singleton`, its title)
 * without its plugin's code, and objects open through `opener`
 * contributions; the canvas owns the layout's shape and only saves it here,
 * except that a pane opened as a `tab` joins the active pane's group in the
 * same write, so it never flashes as a column first.
 * A deleted work session's panes go with it. Every pane opened or closed is
 * reported to telemetry by its kind.
 */
export function activatePanes(sdk: PluginSdk, options: PanesOptions = {}): void {
	const createId = options.createId ?? (() => `pane_${randomUUID()}`);
	const store = panesStore(sdk);
	const initial = readStoredPanes(store.snapshot().byWorkSession, (message) =>
		sdk.logger.warn(message),
	);
	let rawByWorkSession: Map<string, unknown> = initial.rawByWorkSession;

	const panes: DomainObjectProvider<typeof Panes> = sdk.domainObjects.provide(Panes, (ctx) => ({
		initialState: { byWorkSession: initial.byWorkSession },
		methods: {
			open: (input) => openPane(input),
			openObject: ({ workSessionId, ref, activate }) => {
				const kind = openerFor(sdk, ref);
				if (!kind) return null;
				const showing = of(workSessionId).panes.find(
					(pane) => pane.kind === kind && sameRef(pane.object, ref),
				);
				return openPane({
					workSessionId,
					kind,
					object: ref,
					...(showing ? { paneId: showing.id } : {}),
					...(activate !== undefined ? { activate } : {}),
				});
			},
			activate: ({ workSessionId, paneId }) => {
				const current = of(workSessionId);
				requirePane(current, paneId);
				write(workSessionId, { ...current, activePaneId: paneId });
			},
			update: ({ workSessionId, paneId, ...patch }) => {
				const current = of(workSessionId);
				const updated = merge(requirePane(current, paneId), patch);
				write(workSessionId, {
					...current,
					panes: current.panes.map((pane) => (pane.id === paneId ? updated : pane)),
				});
				return updated;
			},
			close: ({ workSessionId, paneId }) => {
				const current = of(workSessionId);
				const index = current.panes.findIndex((pane) => pane.id === paneId);
				if (index === -1) return { closed: false };
				const pane = current.panes[index]!;
				const rest = current.panes.filter((candidate) => candidate.id !== paneId);
				const activePaneId =
					current.activePaneId === paneId
						? (rest[Math.min(index, rest.length - 1)]?.id ?? null)
						: current.activePaneId;
				const layout = pruneLayout(current.layout, rest);
				write(workSessionId, { ...current, panes: rest, activePaneId, layout });
				panes.emit("closed", { workSessionId, pane });
				track(sdk, "pane-closed", { paneType: paneTypeOf(pane.kind) });
				return { closed: true };
			},
			setLayout: ({ workSessionId, layout, activePaneId }) => {
				if (!Object.hasOwn(panes.state.byWorkSession, workSessionId)) return;
				const current = of(workSessionId);
				const knownActive =
					activePaneId === null || current.panes.some((pane) => pane.id === activePaneId);
				write(workSessionId, {
					...current,
					layout: pruneLayout(layout, current.panes),
					...(activePaneId !== undefined && knownActive ? { activePaneId } : {}),
				});
			},
			setArrangement: ({ workSessionId, arrangement }) => {
				write(workSessionId, { ...of(workSessionId), arrangement }, { replaceArrangement: true });
			},
		},
		start() {
			ctx.domainObjects.get(WorkSessions)?.on("deleted", ({ workSession }) => {
				if (Object.hasOwn(panes.state.byWorkSession, workSession.id)) {
					write(workSession.id, null);
				}
			});
		},
	}));

	function openPane(input: OpenPaneInput): Pane {
		const current = of(input.workSessionId);
		const existing = input.paneId
			? current.panes.find((pane) => pane.id === input.paneId)
			: singletonPane(current, input.kind);
		if (existing && existing.kind !== input.kind) {
			throw new KernelError("VALIDATION", "That pane belongs to another kind of pane.");
		}
		const activate = input.activate ?? true;
		if (existing) {
			const updated = merge(existing, input);
			write(input.workSessionId, {
				...current,
				panes: current.panes.map((pane) => (pane.id === existing.id ? updated : pane)),
				activePaneId: activate ? updated.id : current.activePaneId,
			});
			return updated;
		}
		const ordinal =
			Math.max(0, ...current.panes.filter((p) => p.kind === input.kind).map((p) => p.ordinal)) + 1;
		const pane: Pane = {
			id: input.paneId ?? createId(),
			kind: input.kind,
			title: input.title?.trim() || kindTitle(input.kind, ordinal),
			...(input.iconKey ? { iconKey: input.iconKey } : {}),
			...(input.object ? { object: input.object } : {}),
			metadata: input.metadata ?? {},
			ordinal,
		};
		write(input.workSessionId, {
			...current,
			panes: [...current.panes, pane],
			activePaneId: activate || current.activePaneId === null ? pane.id : current.activePaneId,
			...(input.placement === "tab" ? tabLayout(current, pane, activate, input.groupId) : {}),
		});
		panes.emit("opened", { workSessionId: input.workSessionId, pane });
		track(sdk, "pane-opened", { paneType: paneTypeOf(pane.kind) });
		return pane;
	}

	function of(workSessionId: string): WorkSessionPanes {
		return Object.hasOwn(panes.state.byWorkSession, workSessionId)
			? panes.state.byWorkSession[workSessionId]!
			: EMPTY_WORK_SESSION_PANES;
	}
	function write(
		workSessionId: string,
		next: WorkSessionPanes | null,
		options: { readonly replaceArrangement?: boolean } = {},
	): void {
		if (FORBIDDEN_KEYS.has(workSessionId)) {
			throw new KernelError("VALIDATION", `Invalid work session id "${workSessionId}".`);
		}
		const nextState = { ...panes.state.byWorkSession };
		const nextRaw = new Map(rawByWorkSession);
		if (next) {
			nextState[workSessionId] = next;
			const existingRaw = nextRaw.get(workSessionId);
			if (isRecord(existingRaw)) {
				const preserveArrangement =
					!options.replaceArrangement &&
					typeof existingRaw.arrangement === "string" &&
					!KNOWN_ARRANGEMENTS.has(existingRaw.arrangement);
				nextRaw.set(workSessionId, {
					...existingRaw,
					...next,
					...(preserveArrangement ? { arrangement: existingRaw.arrangement } : {}),
				});
			} else {
				nextRaw.set(workSessionId, next);
			}
		} else {
			delete nextState[workSessionId];
			nextRaw.delete(workSessionId);
		}
		store.set({
			byWorkSession: Object.fromEntries(nextRaw) as Record<string, WorkSessionPanes>,
		});
		rawByWorkSession = nextRaw;
		panes.setState({ byWorkSession: nextState });
	}
	function requirePane(current: WorkSessionPanes, paneId: string): Pane {
		const pane = current.panes.find((candidate) => candidate.id === paneId);
		if (!pane) throw new KernelError("NOT_FOUND", "Pane not found.");
		return pane;
	}
	function merge(pane: Pane, patch: PanePatch): Pane {
		const { object: _object, status: _status, ...rest } = pane;
		const object = patch.object === undefined ? pane.object : (patch.object ?? undefined);
		const status = patch.status === undefined ? pane.status : (patch.status ?? undefined);
		return {
			...rest,
			...(patch.title?.trim() ? { title: patch.title.trim() } : {}),
			...(patch.iconKey ? { iconKey: patch.iconKey } : {}),
			...(patch.metadata ? { metadata: patch.metadata } : {}),
			...(object ? { object } : {}),
			...(status ? { status } : {}),
		};
	}
	/**
	 * The layout with `pane` as a tab of the active pane's group. Before the
	 * canvas saves one, it starts from what the canvas shows: a column per pane.
	 */
	function tabLayout(current: WorkSessionPanes, pane: Pane, activate: boolean, groupId?: string) {
		const { activePaneId } = current;
		if (!activePaneId) return {};
		const descriptorOf = (open: Pane) =>
			descriptor({
				id: open.id,
				kind: kindMetadata(open.kind)?.layoutKind ?? "tool",
				title: open.title,
			});
		// Panes the saved layout doesn't list yet get the groups the canvas gives them,
		// so a `groupId` the canvas showed is found here.
		const saved = current.panes.reduce(
			(layout, open) =>
				findPaneGroup(layout, open.id) ? layout : addPane(layout, descriptorOf(open)),
			parseLayoutJson(current.layout) ?? createLayout([], activePaneId),
		);
		const group =
			saved.groups.find((candidate) => candidate.id === groupId) ??
			findPaneGroup(saved, activePaneId);
		if (!group) return {};
		let layout = movePaneToGroup(addPane(saved, descriptorOf(pane)), pane.id, group.id);
		if (!activate) layout = setActivePane(layout, activePaneId);
		return { layout: serializeLayout(layout) };
	}
	function kindMetadata(kind: string) {
		return sdk.extensions.list(PaneKind).find((contribution) => contribution.key === kind)
			?.metadata;
	}
	function singletonPane(current: WorkSessionPanes, kind: string): Pane | undefined {
		if (!kindMetadata(kind)?.singleton) return undefined;
		return current.panes.find((pane) => pane.kind === kind);
	}
	function kindTitle(kind: string, ordinal: number): string {
		const title = kindMetadata(kind)?.title ?? "Pane";
		return ordinal > 1 ? `${title} ${ordinal}` : title;
	}
}
