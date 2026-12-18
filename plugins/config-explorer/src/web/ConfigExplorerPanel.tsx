import { useEffect, useState } from "react";
import {
	BracesIcon,
	CircleAlertIcon,
	PlayIcon,
	ShieldCheckIcon,
	SlidersHorizontalIcon,
} from "lucide-react";

import { KernelClipboard, KernelOs } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	Chats,
	KiloConfigInspection,
	type ConfigInspectionSnapshot,
} from "@kilo-desktop/plugin-core/contracts";
import { Workspaces } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Badge } from "@kilo-desktop/ui/components/badge";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@kilo-desktop/ui/components/tabs";

import { ConfigExplorerInspector } from "../contracts";
import {
	filterConfigSectionsByLayer,
	filterPermissionsByLayer,
	resolveConfigExplorerModel,
	type LayerId,
} from "./model/precedence";
import { ConfigTab } from "./ui/ConfigTab";
import { LayerWaterfall } from "./ui/LayerWaterfall";
import { PermissionsTab } from "./ui/PermissionsTab";
import { PermissionTracePanel } from "./ui/PermissionTracePanel";
import { RawLayersTab } from "./ui/RawLayersTab";
import { ScopeBar, type ChatOption, type WorkspaceOption } from "./ui/ScopeBar";

type ExplorerTab = "permissions" | "config" | "raw" | "trace";

const SERVER_STATUS_LABELS: Record<ConfigInspectionSnapshot["serverStatus"]["status"], string> = {
	ready: "Server ready",
	starting: "Server starting",
	stopped: "Server stopped",
	error: "Server error",
};

/**
 * Right-sidebar panel (`kilo.shell/right-sidebar-panel`) for inspecting Kilo's
 * 8-layer configuration and permission precedence alongside live chats.
 */
export function ConfigExplorerPanel() {
	const coreInspection = useDomainObject(KiloConfigInspection);
	const inspector = useDomainObject(ConfigExplorerInspector);
	const os = useDomainObject(KernelOs);
	const clipboard = useDomainObject(KernelClipboard);

	const workspaces = useDomainObjectState(Workspaces, (state) => state.workspaces);
	const chatsById = useDomainObjectState(Chats, (state) => state.chats);

	const [selectedDirectory, setSelectedDirectory] = useState<string | null>(null);
	const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
	const [selectedAgent, setSelectedAgent] = useState("code");
	const [selectedLayer, setSelectedLayer] = useState<LayerId | null>(null);
	const [activeTab, setActiveTab] = useState<ExplorerTab>("permissions");
	const [refreshNonce, setRefreshNonce] = useState(0);

	const [result, setResult] = useState<{
		readonly key: string;
		readonly scopeKey: string;
		readonly snapshot: ConfigInspectionSnapshot | null;
		readonly error: string | null;
	}>({ key: "", scopeKey: "", snapshot: null, error: null });

	const workspaceOptions: WorkspaceOption[] = workspaces
		? workspaces
				.flatMap((ws) =>
					ws.folders.map((folder) => {
						const folderName = folder.path.split(/[\\/]/).filter(Boolean).at(-1) ?? folder.path;
						return {
							id: `${ws.id}:${folder.path}`,
							label: ws.folders.length > 1 ? `${ws.name} / ${folderName}` : ws.name,
							directory: folder.path,
						};
					}),
				)
				.sort((a, b) => a.label.localeCompare(b.label))
		: [];

	const chatOptions: ChatOption[] = chatsById
		? Object.values(chatsById)
				.sort((a, b) => b.updatedAt - a.updatedAt)
				.map((chat) => ({
					id: chat.id,
					title: chat.title || chat.id,
				}))
		: [];

	// Clear stale selections if a workspace folder or chat was deleted since it was selected.
	const effectiveDirectory =
		selectedDirectory && workspaceOptions.some((ws) => ws.directory === selectedDirectory)
			? selectedDirectory
			: null;
	const effectiveChatId =
		selectedChatId && chatOptions.some((chat) => chat.id === selectedChatId)
			? selectedChatId
			: null;

	const inspectionAvailable = Boolean(coreInspection && inspector);
	const scopeKey = `${effectiveDirectory ?? ""}\0${effectiveChatId ?? ""}`;
	const requestKey = `${scopeKey}\0${refreshNonce}`;
	const loading = inspectionAvailable && result.key !== requestKey;
	const snapshot = result.scopeKey === scopeKey ? result.snapshot : null;
	const error = result.scopeKey === scopeKey ? result.error : null;

	useEffect(() => {
		if (!coreInspection || !inspector) return;
		let active = true;
		inspector.methods
			.inspect({
				...(effectiveDirectory ? { directory: effectiveDirectory } : {}),
				...(effectiveChatId ? { chatId: effectiveChatId } : {}),
			})
			.then((nextSnapshot) => {
				if (!active) return;
				setResult({ key: requestKey, scopeKey, snapshot: nextSnapshot, error: null });
			})
			.catch((caught: unknown) => {
				if (!active) return;
				setResult((prev) => ({
					key: requestKey,
					scopeKey,
					snapshot: prev.scopeKey === scopeKey ? prev.snapshot : null,
					error: caught instanceof Error ? caught.message : String(caught),
				}));
			});
		return () => {
			active = false;
		};
	}, [coreInspection, inspector, effectiveDirectory, effectiveChatId, scopeKey, requestKey]);

	if (!inspectionAvailable) {
		return (
			<div
				className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4"
				data-qa-id="config-explorer-panel"
			>
				<div
					className="bg-foreground/[0.045] text-muted-foreground rounded-lg px-4 py-6 text-sm"
					data-qa-id="config-explorer-unavailable"
				>
					Kilo core config inspection is unavailable.
				</div>
			</div>
		);
	}

	const initialModel = snapshot
		? resolveConfigExplorerModel(snapshot, { agent: selectedAgent })
		: null;
	const effectiveAgent =
		initialModel && !initialModel.availableAgents.includes(selectedAgent)
			? (initialModel.availableAgents[0] ?? "code")
			: selectedAgent;
	const model =
		snapshot && effectiveAgent !== selectedAgent
			? resolveConfigExplorerModel(snapshot, { agent: effectiveAgent })
			: initialModel;
	const visiblePermissions = model
		? filterPermissionsByLayer(model.effectivePermissions, selectedLayer)
		: [];
	const visibleConfigSections = model
		? filterConfigSectionsByLayer(model.configSections, selectedLayer)
		: [];
	const revealPath = os
		? (filePath: string) => {
				void (async () => {
					try {
						await os.methods.showItemInFolder({ path: filePath });
					} catch (cause) {
						toast.error("Couldn't reveal file", {
							description: cause instanceof Error ? cause.message : filePath,
						});
					}
				})();
			}
		: undefined;
	const writeClipboard = clipboard
		? async (text: string) => {
				await clipboard.methods.writeText({ text });
			}
		: undefined;

	return (
		<div
			className="flex h-full min-h-0 flex-col overflow-hidden"
			data-qa-id="config-explorer-panel"
		>
			<div className="border-border-subtle flex shrink-0 flex-col gap-2.5 border-b px-4 py-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<span className="text-muted-foreground text-xs">
						Inspect effective configuration, permission provenance &amp; rule traces
					</span>
					{snapshot ? (
						<Badge
							variant={snapshot.serverStatus.status === "ready" ? "soft" : "outline"}
							className="text-[11px]"
							data-qa-id="config-explorer-server-status"
						>
							{SERVER_STATUS_LABELS[snapshot.serverStatus.status]}
							{snapshot.serverStatus.status === "ready" && snapshot.serverStatus.version
								? ` · v${snapshot.serverStatus.version}`
								: ""}
						</Badge>
					) : null}
				</div>

				<ScopeBar
					workspaces={workspaceOptions}
					selectedDirectory={effectiveDirectory}
					onSelectDirectory={setSelectedDirectory}
					chats={chatOptions}
					selectedChatId={effectiveChatId}
					onSelectChatId={setSelectedChatId}
					agents={model?.availableAgents ?? ["code"]}
					selectedAgent={effectiveAgent}
					onSelectAgent={setSelectedAgent}
					loading={loading}
					onRefresh={() => setRefreshNonce((value) => value + 1)}
				/>
			</div>

			{error ? (
				<div
					role="alert"
					className="border-destructive/30 bg-destructive/10 text-destructive mx-4 mt-3 flex shrink-0 items-start gap-2 rounded-lg border px-4 py-3 text-xs"
					data-qa-id="config-explorer-error"
				>
					<CircleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
					<span>{error}</span>
				</div>
			) : null}

			{model ? (
				<div className="flex min-h-0 flex-1 overflow-hidden">
					<LayerWaterfall
						layers={model.layers}
						selectedLayer={selectedLayer}
						onSelectLayer={setSelectedLayer}
						onRevealPath={revealPath}
					/>

					<Tabs
						value={activeTab}
						onValueChange={(value) => setActiveTab(value as ExplorerTab)}
						className="flex min-h-0 min-w-0 flex-1 flex-col gap-0 overflow-hidden"
					>
						<div className="border-border-subtle shrink-0 border-b px-4 py-2.5">
							<TabsList data-qa-id="config-explorer-tabs">
								<TabsTrigger
									value="permissions"
									className="px-3 text-xs"
									data-qa-id="config-explorer-tab-permissions"
								>
									<ShieldCheckIcon className="size-3.5" aria-hidden="true" />
									Permissions ({visiblePermissions.length})
								</TabsTrigger>
								<TabsTrigger
									value="config"
									className="px-3 text-xs"
									data-qa-id="config-explorer-tab-config"
								>
									<SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
									Config ({visibleConfigSections.length})
								</TabsTrigger>
								<TabsTrigger
									value="raw"
									className="px-3 text-xs"
									data-qa-id="config-explorer-tab-raw"
								>
									<BracesIcon className="size-3.5" aria-hidden="true" />
									Raw
								</TabsTrigger>
								<TabsTrigger
									value="trace"
									className="px-3 text-xs"
									data-qa-id="config-explorer-tab-trace"
								>
									<PlayIcon className="size-3.5" aria-hidden="true" />
									Trace
								</TabsTrigger>
							</TabsList>
						</div>

						<div className="min-h-0 flex-1 overflow-y-auto p-4">
							<TabsContent value="permissions" className="min-w-0">
								<PermissionsTab model={model} selectedLayer={selectedLayer} />
							</TabsContent>

							<TabsContent value="config" className="min-w-0">
								<ConfigTab sections={model.configSections} selectedLayer={selectedLayer} />
							</TabsContent>

							<TabsContent value="raw" className="min-w-0">
								<RawLayersTab
									layers={model.layers}
									liveConfig={model.liveConfig}
									selectedLayer={selectedLayer}
									onRevealPath={revealPath}
									writeClipboard={writeClipboard}
								/>
							</TabsContent>

							<TabsContent value="trace" className="min-w-0">
								<PermissionTracePanel model={model} />
							</TabsContent>
						</div>
					</Tabs>
				</div>
			) : loading ? (
				<div className="p-4">
					<div
						className="bg-foreground/[0.045] text-muted-foreground rounded-lg px-4 py-8 text-center text-xs"
						data-qa-id="config-explorer-loading"
					>
						Inspecting Kilo configuration layers…
					</div>
				</div>
			) : null}
		</div>
	);
}
