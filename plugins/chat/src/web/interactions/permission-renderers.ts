import type { SessionMessageInfo } from "@kilocode/client";

import type { Contribution } from "@kilo-desktop/kernel";
import { useExtensions } from "@kilo-desktop/kernel/web";
import { Tool, toolWireName } from "@kilo-desktop/plugin-core/contracts";

import {
	PermissionRenderer,
	permissionRendererApplies,
	type PermissionInteraction,
	type QuestionOptionInteraction,
} from "../../contracts";
import { useOptionalExtensions } from "../optional-extensions";
import { toolArgs } from "../timeline/tool-args";
import { findKiloTool } from "../tools/kilo-tool";

export type PermissionRendererContribution = Contribution<typeof PermissionRenderer>;

/**
 * The arguments of the tool call a permission request is about. The request
 * names the call (`source: {messageID, id}`: the step and the call) but
 * carries no arguments, so the stored call is found among the session's
 * messages, in the named step first.
 */
export function findPermissionToolArgs(
	messages: readonly SessionMessageInfo[],
	source: { readonly messageID: string; readonly id: string } | undefined,
): Record<string, unknown> | undefined {
	if (!source?.id) return undefined;
	const step = messages.find((message) => message.id === source.messageID);
	const tool =
		(step ? findKiloTool([step], source.id) : undefined) ?? findKiloTool(messages, source.id);
	return tool ? toolArgs(tool) : undefined;
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;

/**
 * The arguments a permission request is about. Kilo sends the call's input in
 * `metadata.input`; for a call inside a Code Mode script that is the only
 * place they are, since `source` names the script's `execute` call. Requests
 * without it fall back to the named call's arguments.
 */
export function permissionToolArgs(
	metadata: Readonly<Record<string, unknown>>,
	messages: readonly SessionMessageInfo[],
	source: { readonly messageID: string; readonly id: string } | undefined,
): Record<string, unknown> | undefined {
	const input = asRecord(metadata["input"]);
	return input ?? findPermissionToolArgs(messages, source);
}

/** The contributions that apply to a permission request, highest priority first. */
export function permissionRenderers(
	contributions: readonly PermissionRendererContribution[],
	request: Partial<Pick<PermissionInteraction, "toolKey" | "action">>,
): PermissionRendererContribution[] {
	return contributions.filter(
		(contribution) =>
			contribution.implementation !== undefined &&
			permissionRendererApplies(contribution.metadata, request),
	);
}

export interface PermissionPresentation {
	readonly title: string | undefined;
	readonly allowAlways: boolean;
	readonly showResources: boolean;
	readonly details: readonly PermissionRendererContribution[];
}

/** What the applicable contributions make of a permission request. */
export function presentPermission(
	contributions: readonly PermissionRendererContribution[],
	request: PermissionInteraction,
): PermissionPresentation {
	const applicable = permissionRenderers(contributions, request);
	let title: string | undefined;
	let allowAlways = true;
	let showResources = true;
	for (const { implementation } of applicable) {
		title ??= implementation?.permissionTitle?.(request);
		if (implementation?.allowAlways?.(request) === false) allowAlways = false;
		if (implementation?.showResources?.(request) === false) showResources = false;
	}
	return {
		title,
		allowAlways,
		showResources,
		details: applicable.filter((contribution) => contribution.implementation?.PermissionDetail),
	};
}

/** Warnings the contributions raise for a question's answer, without repeats. */
export function questionOptionWarnings(
	contributions: readonly PermissionRendererContribution[],
	option: QuestionOptionInteraction,
): string[] {
	const warnings = new Set<string>();
	for (const { implementation } of contributions) {
		const warning = implementation?.optionWarning?.(option);
		if (warning) warnings.add(warning);
	}
	return [...warnings];
}

/** The window's permission renderers. */
export function usePermissionRenderers(): readonly PermissionRendererContribution[] {
	const contributions = useExtensions(PermissionRenderer);
	return contributions.filter((contribution) => contribution.implementation !== undefined);
}

/**
 * The `kilo.core/tool` contribution key a permission names by its wire
 * name (`desktop_terminal_open` → `kilo.terminal/open`),
 * as kilo.core sets `PermissionRequest.toolKey`.
 */
export function toolKeyOf(
	tools: readonly { readonly key: string }[],
	permission: string,
): string | undefined {
	return tools.find((tool) => toolWireName(tool.key) === permission)?.key;
}

/** The window's desktop tools, by wire name, for `toolKeyOf`. */
export function useDesktopTools(): readonly Contribution<typeof Tool>[] {
	return useOptionalExtensions(Tool);
}
