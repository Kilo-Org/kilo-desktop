import type { DomainObjectContext, PluginSdk } from "@kilo-desktop/kernel";
import { Chats, type PermissionReply } from "@kilo-desktop/plugin-core/contracts";

import {
	PERMISSION_LOG_LIMIT,
	Workspaces,
	type PermissionDecision,
	type PermissionRuleEntry,
	type WorkspaceConfig,
} from "../../contracts/model";
import { permissionLogStore } from "../storage/stores";

const ACTIONS = new Set(["allow", "ask", "deny"]);
const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** A kilo.json `permission` value as rules, in file order (`null` entries remove a rule, so are left out). */
export function permissionRulesIn(permission: unknown): PermissionRuleEntry[] {
	if (typeof permission === "string" && ACTIONS.has(permission)) {
		return [{ tool: "*", pattern: "*", action: permission as PermissionRuleEntry["action"] }];
	}
	if (!isRecord(permission)) return [];
	const rules: PermissionRuleEntry[] = [];
	for (const [tool, value] of Object.entries(permission)) {
		if (typeof value === "string" && ACTIONS.has(value)) {
			rules.push({ tool, pattern: "*", action: value as PermissionRuleEntry["action"] });
		} else if (isRecord(value)) {
			for (const [pattern, action] of Object.entries(value)) {
				if (typeof action === "string" && ACTIONS.has(action)) {
					rules.push({ tool, pattern, action: action as PermissionRuleEntry["action"] });
				}
			}
		}
	}
	return rules;
}

/**
 * The edit to a tool's entry in kilo.json's `permission` that sets one
 * pattern's action (`undefined` removes it). A tool set to one action for
 * everything becomes `{ "*": action }` first, so its rule is kept.
 */
export function toolPermissionAfter(
	current: unknown,
	pattern: string,
	action: PermissionRuleEntry["action"] | undefined,
): unknown {
	const patterns: Record<string, unknown> = isRecord(current)
		? { ...current }
		: typeof current === "string"
			? { "*": current }
			: {};
	if (action === undefined) delete patterns[pattern];
	else patterns[pattern] = action;
	const keys = Object.keys(patterns);
	if (keys.length === 0) return undefined;
	if (keys.length === 1 && keys[0] === "*") return patterns["*"];
	return patterns;
}

const DECISIONS: Record<PermissionReply["reply"], PermissionDecision["decision"]> = {
	once: "allowed-once",
	always: "always-allowed",
	reject: "blocked",
};

/**
 * Keeps each workspace's permission decisions from kilo.core's
 * `permission-replied`, attributed through the chat's workspace stamp
 * (a chat of no known workspace is not logged). Stored on this computer
 * only, newest first, `PERMISSION_LOG_LIMIT` per workspace; a deleted
 * workspace's log goes with it. The store is read at once; `follow` starts
 * listening from inside the workspace-config domain object, so its
 * subscriptions end with it.
 */
export function permissionDecisionLog(
	sdk: PluginSdk,
	options: { readonly createId: () => string; readonly now: () => number },
) {
	const store = permissionLogStore(sdk);
	const setLog = (workspaceId: string, entries: PermissionDecision[] | undefined) => {
		const byWorkspace = { ...store.snapshot().byWorkspace };
		if (entries && entries.length > 0) byWorkspace[workspaceId] = entries;
		else delete byWorkspace[workspaceId];
		store.set({ byWorkspace });
	};

	return {
		entries: (workspaceId: string) => ({
			entries: store.snapshot().byWorkspace[workspaceId] ?? [],
		}),
		clear: (workspaceId: string) => setLog(workspaceId, undefined),
		follow(
			ctx: Pick<DomainObjectContext<typeof WorkspaceConfig>, "domainObjects" | "onDispose">,
			announce: (event: { workspaceId: string; entry: PermissionDecision }) => void,
		) {
			const knownWorkspace = (workspaceId: string | null | undefined) =>
				workspaceId &&
				ctx.domainObjects
					.get(Workspaces)
					?.getState()
					.workspaces.some((workspace) => workspace.id === workspaceId)
					? workspaceId
					: null;
			let stopReplies: (() => void) | undefined;
			const stopChats = ctx.domainObjects.track(Chats, {
				added(chats) {
					stopReplies = chats.on("permission-replied", (reply) => {
						const workspaceId = knownWorkspace(chats.getState().chats[reply.chatId]?.workspaceId);
						if (!workspaceId) return;
						const entry: PermissionDecision = {
							id: options.createId(),
							at: options.now(),
							chatId: reply.chatId,
							tool: reply.permission ?? null,
							patterns: reply.patterns,
							decision: DECISIONS[reply.reply],
							by: reply.interactive ? "you" : "auto",
						};
						const entries = [entry, ...(store.snapshot().byWorkspace[workspaceId] ?? [])];
						setLog(workspaceId, entries.slice(0, PERMISSION_LOG_LIMIT));
						announce({ workspaceId, entry });
					});
				},
				removed() {
					stopReplies?.();
					stopReplies = undefined;
				},
			});
			let stopDeletes: (() => void) | undefined;
			const stopWorkspaces = ctx.domainObjects.track(Workspaces, {
				added(workspaces) {
					stopDeletes = workspaces.on(
						"deleted",
						({ before }) => before && setLog(before.id, undefined),
					);
				},
				removed() {
					stopDeletes?.();
					stopDeletes = undefined;
				},
			});
			ctx.onDispose(() => {
				stopReplies?.();
				stopDeletes?.();
				stopChats();
				stopWorkspaces();
			});
		},
	};
}
