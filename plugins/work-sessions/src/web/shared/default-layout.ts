import type { PluginSdk } from "@kilo-desktop/kernel";

import {
	CHAT_LAYOUTS_FLAG_KEY,
	LayoutPresets,
	PaneArrangement,
	PaneKind,
	Panes,
} from "../../contracts";
import {
	applyLayoutTemplate,
	templateArrangementsOf,
	type TemplateKinds,
} from "../layouts/layout-template";
import type { PaneKindContribution } from "./pane-kinds";
import { reportFailure } from "./report-failure";

function templateKindsOf(sdk: PluginSdk): TemplateKinds {
	const byKey = new Map<string, PaneKindContribution>(
		sdk.extensions.list(PaneKind).map((kind) => [kind.key, kind]),
	);
	return { byKey, layoutKindOf: (kind) => byKey.get(kind)?.metadata.layoutKind ?? "tool" };
}

/**
 * Lays a work session just created out with the default preset, if there is
 * one. A session started with a message already has its chat's pane: it takes
 * the preset's first slot of its kind (or a column of its own) and stays the
 * active pane, so the person sees the chat they started. Never rejects: a
 * failure is reported, and the work session keeps the panes it has.
 */
export async function applyDefaultLayout(sdk: PluginSdk, workSessionId: string): Promise<void> {
	const presets = sdk.domainObjects.get(LayoutPresets);
	const panes = sdk.domainObjects.get(Panes);
	if (!sdk.context.get(CHAT_LAYOUTS_FLAG_KEY) || !presets || !panes) return;
	const { presets: saved, defaultPresetId } = presets.getState();
	const preset = saved.find((entry) => entry.id === defaultPresetId);
	if (!preset) return;
	await applyLayoutTemplate(panes, workSessionId, preset.template, templateKindsOf(sdk), {
		arrangements: templateArrangementsOf(sdk.extensions.list(PaneArrangement)),
		keepActive: true,
	}).catch(
		reportFailure("Could not apply the default layout", "The session opened without all of it."),
	);
}
