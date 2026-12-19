import { ArrowUpRightIcon } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";

import { RenderContribution, useDomainObject, useExtensions } from "@kilo-desktop/kernel/web";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";
import { Button } from "@kilo-desktop/ui/components/button";

import { ModelPicker, type ModelPickerProps, type Workspace } from "../../../contracts";

/** What a settings page edits: one workspace's own kilo.json, or Global Defaults (the global one). */
export type SettingsScope = { kind: "workspace"; workspace: Workspace } | { kind: "global" };

/** The pages Global Defaults shares with workspace settings. */
export type GlobalDefaultsPage = "memory" | "agents" | "models" | "permissions" | "tools";

export const GLOBAL_DEFAULTS_SECTION = "kilo.work-sessions/global-defaults";
/** The `kilo.shell/setting` for each Global Defaults page, so `openSettings` can open it. */
export const globalDefaultsSetting = (page: GlobalDefaultsPage) =>
	`kilo.work-sessions/global-defaults-${page}`;

/** The workspace id a scope's domain methods take: `null` for Global Defaults. */
export const scopeId = (scope: SettingsScope) =>
	scope.kind === "global" ? null : scope.workspace.id;
/** Re-read a scope's data when the workspace changes (a new primary folder means a new kilo.json). */
export const scopeKey = (scope: SettingsScope) =>
	scope.kind === "global" ? ["global"] : [scope.workspace.id, scope.workspace.updatedAt];

/** Runs before leaving for Settings, e.g. closing workspace settings. */
const LeaveContext = createContext<(() => void) | null>(null);

export function LeaveForGlobalDefaults({
	onLeave,
	children,
}: {
	onLeave: () => void;
	children: ReactNode;
}) {
	return <LeaveContext.Provider value={onLeave}>{children}</LeaveContext.Provider>;
}

/** Opens Settings › Global Defaults on a page; null where Settings can't be opened. */
export function useOpenGlobalDefaults(): ((page: GlobalDefaultsPage) => void) | null {
	const navigation = useDomainObject(Navigation);
	const leave = useContext(LeaveContext);
	if (!navigation) return null;
	return (page) => {
		leave?.();
		void navigation.methods.openSettings({
			section: GLOBAL_DEFAULTS_SECTION,
			setting: globalDefaultsSetting(page),
		});
	};
}

/** The little arrow beside an inherited value, opening where it is set. */
export function GlobalDefaultsLink({ page, label }: { page: GlobalDefaultsPage; label: string }) {
	const open = useOpenGlobalDefaults();
	if (!open) return null;
	return (
		<Button
			type="button"
			variant="ghost"
			size="icon-xs"
			className="text-muted-foreground hover:text-foreground -my-1 size-5"
			aria-label={label}
			title="Open in Settings › Global Defaults"
			onClick={() => open(page)}
		>
			<ArrowUpRightIcon />
		</Button>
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
