import type { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { RenderContribution, useDomainObject, useExtensions } from "@kilo-desktop/kernel/web";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";
import { GlobalSettingsButton } from "@kilo-desktop/ui/components/settings-page-header";

import { ModelPicker, type ModelPickerProps, type Workspace } from "../../../contracts";

/** What a settings page edits: one workspace's own kilo.json or the global one. */
export type SettingsScope = { kind: "workspace"; workspace: Workspace } | { kind: "global" };

/** The workspace id a scope's domain methods take: `null` for global settings. */
export const scopeId = (scope: SettingsScope) =>
	scope.kind === "global" ? null : scope.workspace.id;
/** Re-read a scope's data when the workspace changes (a new primary folder means a new kilo.json). */
export const scopeKey = (scope: SettingsScope) =>
	scope.kind === "global" ? ["global"] : [scope.workspace.id, scope.workspace.updatedAt];

/** The workspace behind Global settings may be displaying an inherited value. */
export function updateScopedSettings(client: QueryClient, key: readonly unknown[], value: unknown) {
	client.setQueryData(key, value);
	if (key[2] === "global") {
		void client.invalidateQueries({
			queryKey: key.slice(0, 2),
			predicate: (query) => query.queryKey[2] !== "global",
		});
	}
}

/** Open the matching AI section directly from an inherited value. */
export function GlobalSettingsLink({
	page,
	label,
}: {
	page: "memory" | "models" | "permissions";
	label: string;
}) {
	const navigation = useDomainObject(Navigation);
	if (!navigation) return null;
	return (
		<GlobalSettingsButton
			label={label}
			onClick={() => {
				void navigation.methods.openSettings({ section: `kilo.work-sessions/${page}` });
			}}
		/>
	);
}

/**
 * The model picker contribution (kilo.chat's), rendered as its own plugin so
 * it reads the model catalog with its own access; null when there is none.
 */
export function useModelPicker(): ((props: ModelPickerProps) => ReactNode) | null {
	const contribution = useExtensions(ModelPicker).find((entry) => entry.implementation);
	if (!contribution) return null;
	return (props) => <RenderContribution contribution={contribution} props={props} />;
}
