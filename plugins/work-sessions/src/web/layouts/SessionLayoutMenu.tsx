import {
	CheckIcon,
	ChevronDownIcon,
	PanelsTopLeftIcon,
	PencilIcon,
	SaveIcon,
	StarIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import { useEffect, useId, useState, type ComponentType, type ReactNode } from "react";

import {
	useContextKey,
	useDomainObject,
	useDomainObjectState,
	useExtensions,
	useSdk,
} from "@kilo-desktop/kernel/web";
import { Chats } from "@kilo-desktop/plugin-core/contracts";
import { Alert, AlertDescription, AlertTitle } from "@kilo-desktop/ui/components/alert";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@kilo-desktop/ui/components/alert-dialog";
import { Badge } from "@kilo-desktop/ui/components/badge";
import { Button } from "@kilo-desktop/ui/components/button";
import { Checkbox } from "@kilo-desktop/ui/components/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@kilo-desktop/ui/components/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import { Empty, EmptyHeader, EmptyTitle } from "@kilo-desktop/ui/components/empty";
import { Field, FieldGroup, FieldLabel } from "@kilo-desktop/ui/components/field";
import { Input } from "@kilo-desktop/ui/components/input";
import {
	Item,
	ItemActions,
	ItemContent,
	ItemGroup,
	ItemMedia,
	ItemTitle,
} from "@kilo-desktop/ui/components/item";
import { ToggleGroup, ToggleGroupItem } from "@kilo-desktop/ui/components/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { cn } from "@kilo-desktop/ui/lib/utils";

import {
	arrangementIdOf,
	CHAT_LAYOUTS_FLAG_KEY,
	LayoutPresets,
	PaneArrangement,
	Panes,
	type LayoutPreset,
	type LayoutPresetsState,
	type Pane,
	type PaneArrangementId,
	type WorkSession,
} from "../../contracts";
import { openerFor } from "../../contracts/model/openers";
import { useWorkSessionPanes } from "../panes/use-work-session-panes";
import {
	closePane,
	flushPendingLayout,
	sessionPanesOf,
	setArrangement,
} from "../shared/pane-actions";
import { implementationOf, usePaneKinds } from "../shared/pane-kinds";
import { paneTitle } from "../shared/pane-title";
import { notify, reportFailure } from "../shared/report-failure";
import { useTracker } from "../shared/telemetry";
import { closedChatsOf } from "./closed-chats";
import {
	applyLayoutTemplate,
	captureLayoutTemplate,
	planLayoutTemplate,
	templateArrangementsOf,
	type CapturedTemplate,
} from "./layout-template";

const MAX_SEGMENTED_ARRANGEMENTS = 3;

const selectState = (state: LayoutPresetsState) => state;

const messageOf = (reason: unknown, fallback: string) =>
	reason instanceof Error ? reason.message : fallback;

interface ArrangementOption {
	readonly id: PaneArrangementId;
	readonly title: string;
	readonly isDefault: boolean;
	readonly icon: ComponentType<{
		className?: string;
		"data-qa-id"?: string;
		"aria-hidden"?: boolean;
	}>;
}

function ArrangementSection({
	options,
	activeId,
	disabled,
	onSelect,
}: {
	readonly options: readonly ArrangementOption[];
	readonly activeId: PaneArrangementId;
	readonly disabled: boolean;
	readonly onSelect: (arrangement: PaneArrangementId) => void;
}) {
	return (
		<DropdownMenuGroup>
			<DropdownMenuLabel>Arrangement</DropdownMenuLabel>
			{options.length <= MAX_SEGMENTED_ARRANGEMENTS ? (
				<div className="px-1 pb-1">
					<ToggleGroup
						aria-label="Arrangement"
						data-qa-id="chat-pane-arrangement-group"
						value={[activeId]}
						onValueChange={(next) => {
							const picked = next[0];
							if (!picked || picked === activeId) return;
							onSelect(picked);
						}}
						size="sm"
						spacing={1}
						className="bg-muted/60 grid w-full auto-cols-fr grid-flow-col gap-0.5 rounded-md p-0.5"
					>
						{options.map((option) => {
							const Icon = option.icon;
							return (
								<ToggleGroupItem
									key={option.id}
									value={option.id}
									disabled={disabled}
									data-qa-id={`chat-pane-arrangement-${option.id}`}
									className="text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground flex h-auto min-w-0 flex-col items-center justify-center gap-1 rounded-[calc(var(--radius-md)-2px)] px-2 py-1.5 text-[11px] leading-tight font-medium hover:bg-transparent aria-pressed:shadow-xs"
								>
									<Icon
										className="size-3.5"
										data-qa-id={`chat-pane-arrangement-icon-${option.id}`}
										aria-hidden
									/>
									<span className="max-w-full truncate">{option.title}</span>
								</ToggleGroupItem>
							);
						})}
					</ToggleGroup>
				</div>
			) : (
				<DropdownMenuRadioGroup
					value={activeId}
					data-qa-id="chat-pane-arrangement-group"
					onValueChange={(picked) => {
						if (picked && picked !== activeId) onSelect(picked);
					}}
				>
					{options.map((option) => {
						const Icon = option.icon;
						return (
							<DropdownMenuRadioItem
								key={option.id}
								value={option.id}
								disabled={disabled}
								data-qa-id={`chat-pane-arrangement-${option.id}`}
							>
								<Icon
									className="size-3.5"
									data-qa-id={`chat-pane-arrangement-icon-${option.id}`}
									aria-hidden
								/>
								<span className="min-w-0 flex-1 truncate">{option.title}</span>
							</DropdownMenuRadioItem>
						);
					})}
				</DropdownMenuRadioGroup>
			)}
		</DropdownMenuGroup>
	);
}

function LayoutAction({
	label,
	qaId,
	disabled,
	onClick,
	children,
	destructive = false,
}: {
	label: string;
	qaId: string;
	disabled: boolean;
	onClick: () => void;
	children: ReactNode;
	destructive?: boolean;
}) {
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						aria-label={label}
						data-qa-id={qaId}
						disabled={disabled}
						onClick={onClick}
						className={destructive ? "hover:text-destructive" : undefined}
					/>
				}
			>
				{children}
			</TooltipTrigger>
			<TooltipContent>{label}</TooltipContent>
		</Tooltip>
	);
}

const LIST_FORMAT = new Intl.ListFormat("en", { type: "conjunction" });

const titlesOf = (panes: readonly Pane[], titleOf: (pane: Pane) => string) =>
	LIST_FORMAT.format(panes.map(titleOf));

/**
 * What applying a layout closes: the panes it has no slot for, split into
 * those that can be opened again (a chat, a file) and those whose contents
 * are lost (a terminal's process, an unsent draft).
 */
function ClosingPanes({
	panes,
	reopens,
	titleOf,
}: {
	readonly panes: readonly Pane[];
	readonly reopens: (pane: Pane) => boolean;
	readonly titleOf: (pane: Pane) => string;
}) {
	const reopenable = panes.filter(reopens);
	const lost = panes.filter((pane) => !reopens(pane));
	const verb = (count: number, one: string, many: string) => (count === 1 ? one : many);
	return (
		<>
			<p>
				This layout has no place for {titlesOf(panes, titleOf)}, so applying it closes{" "}
				{verb(panes.length, "it", "them")}.
			</p>
			{reopenable.length > 0 ? <p>{titlesOf(reopenable, titleOf)} can be reopened later.</p> : null}
			{lost.length > 0 ? (
				<p>
					{titlesOf(lost, titleOf)} can't be reopened: anything running or unsent in{" "}
					{verb(lost.length, "it", "them")} is lost.
				</p>
			) : null}
		</>
	);
}

/** One layout action at a time, with its failure kept for the open dialog or a toast. */
function useLayoutAction() {
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const run = (operation: () => Promise<unknown>, onSuccess?: () => void) => {
		setError(null);
		setPending(true);
		void operation()
			.then(
				() => onSuccess?.(),
				(reason: unknown) => setError(messageOf(reason, "The layout action failed.")),
			)
			.finally(() => setPending(false));
	};
	return { pending, error, setError, run };
}

/**
 * The open work session's unified Layout menu: switches canvas pane
 * arrangements (`kilo.work-sessions/pane-arrangement`) via a compact segmented
 * picker (or radio list at 4+ modes) and, while `kernel/flag:chat-layouts` is
 * on and the `layout-presets` domain object is available, applies, saves, and
 * manages layout presets underneath.
 */
export function SessionLayoutMenu({ workSession }: { readonly workSession: WorkSession }) {
	const chatLayoutsEnabled = useContextKey(CHAT_LAYOUTS_FLAG_KEY);
	const layouts = useDomainObject(LayoutPresets);
	const state = useDomainObjectState(LayoutPresets, selectState);
	const panes = useDomainObject(Panes);
	const sessionPanes = useWorkSessionPanes(workSession.id);
	const chats = useDomainObject(Chats);
	const sdk = useSdk();
	const kinds = usePaneKinds();
	const contributedArrangements = useExtensions(PaneArrangement);
	const arrangements = templateArrangementsOf(contributedArrangements);
	const fieldId = useId();
	const action = useLayoutAction();
	const track = useTracker();
	const [menuOpen, setMenuOpen] = useState(false);
	const [snapshot, setSnapshot] = useState<CapturedTemplate | null>(null);
	const [name, setName] = useState("");
	const [makeDefault, setMakeDefault] = useState(false);
	const [managing, setManaging] = useState(false);
	const [renaming, setRenaming] = useState<LayoutPreset | null>(null);
	const [updating, setUpdating] = useState<LayoutPreset | null>(null);
	const [deleting, setDeleting] = useState<LayoutPreset | null>(null);
	const [confirming, setConfirming] = useState<{
		readonly preset: LayoutPreset;
		readonly closing: readonly Pane[];
	} | null>(null);
	const { pending, error } = action;

	useEffect(() => {
		if (!error || snapshot || managing || deleting || confirming) return;
		notify({ level: "error", title: "Layout action failed", description: error });
	}, [confirming, deleting, error, managing, snapshot]);

	const arrangementOptions: ArrangementOption[] = [];
	const seenIds = new Set<string>();
	const sortedArrangements = [...contributedArrangements]
		.filter((entry) => entry.implementation !== undefined)
		.sort((a, b) => a.metadata.order - b.metadata.order);
	for (const entry of sortedArrangements) {
		if (!entry.implementation) continue;
		const id = arrangementIdOf(entry);
		if (seenIds.has(id)) continue;
		seenIds.add(id);
		arrangementOptions.push({
			id,
			title: entry.metadata.title,
			isDefault: entry.metadata.isDefault,
			icon: entry.implementation.icon,
		});
	}

	const showPresets = Boolean(chatLayoutsEnabled && layouts && state);
	const showArrangements = arrangementOptions.length > 0;
	if (!showPresets && (sessionPanes.panes.length === 0 || !showArrangements)) return null;

	const activeOption =
		arrangementOptions.find((option) => option.id === sessionPanes.arrangement) ??
		arrangementOptions.find((option) => option.isDefault) ??
		arrangementOptions[0];
	const activeId = activeOption?.id ?? sessionPanes.arrangement;
	const TriggerIcon = activeOption?.icon ?? PanelsTopLeftIcon;
	const triggerTooltip = activeOption ? `Layout · ${activeOption.title}` : "Layout";

	const methods = layouts?.methods;
	const presets = state?.presets ?? [];
	const defaultPresetId = state?.defaultPresetId ?? null;

	const errorAlert = error ? (
		<Alert variant="destructive">
			<AlertTitle>Layout action failed</AlertTitle>
			<AlertDescription>{error}</AlertDescription>
		</Alert>
	) : null;

	function selectArrangement(next: PaneArrangementId) {
		setMenuOpen(false);
		if (!panes) return;
		void setArrangement(panes, workSession.id, next, track).catch(
			reportFailure("Could not change the arrangement", "Nothing changed."),
		);
	}

	async function openSave(preset?: LayoutPreset) {
		action.setError(null);
		if (!panes) {
			action.setError("This session's panes are unavailable.");
			return;
		}
		try {
			await flushPendingLayout(workSession.id);
			const current = captureLayoutTemplate(
				sessionPanesOf(panes, workSession.id),
				kinds,
				arrangements,
			);
			if (current.template.slots.length === 0) {
				action.setError("No reusable panes to save. Open a pane with + first.");
				return;
			}
			setSnapshot(current);
			setUpdating(preset ?? null);
			setName(preset?.name ?? "");
			setMakeDefault(false);
		} catch (reason) {
			action.setError(messageOf(reason, "Could not capture the current layout."));
		}
	}

	function closedChats() {
		if (!panes) return [];
		return closedChatsOf(
			workSession,
			chats?.getState().chats ?? {},
			sessionPanesOf(panes, workSession.id).panes,
			(object) => openerFor(sdk, object),
		);
	}

	/** Whether a closed pane can be opened again: it shows an object (a chat, a file) an opener opens. */
	function reopens(pane: Pane): boolean {
		return pane.object !== undefined && openerFor(sdk, pane.object) !== undefined;
	}

	function applyNow(preset: LayoutPreset, onApplied?: () => void) {
		if (!panes) return;
		action.run(
			async () => {
				await flushPendingLayout(workSession.id);
				await applyLayoutTemplate(panes, workSession.id, preset.template, kinds, {
					closed: closedChats(),
					close: (pane) =>
						closePane(panes, workSession.id, pane.id, (kind) =>
							implementationOf(kinds.byKey.get(kind)),
						),
					arrangements,
				});
			},
			() => {
				onApplied?.();
				track("layout-preset-applied");
			},
		);
	}

	/** Applies a preset, first asking when it would close panes it has no slot for. */
	function apply(preset: LayoutPreset) {
		if (!panes) return;
		const { unplaced } = planLayoutTemplate(
			preset.template,
			sessionPanesOf(panes, workSession.id),
			kinds,
			{ closed: closedChats() },
		);
		if (unplaced.length > 0) setConfirming({ preset, closing: unplaced });
		else applyNow(preset);
	}

	function closeSave() {
		setSnapshot(null);
		setRenaming(null);
		action.setError(null);
	}

	function closeManage() {
		setManaging(false);
		setRenaming(null);
		action.setError(null);
	}

	function cancelRename() {
		setRenaming(null);
		action.setError(null);
	}

	return (
		<>
			<DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
				<Tooltip>
					<TooltipTrigger
						render={
							<DropdownMenuTrigger
								data-qa-id="chat-layouts-menu"
								data-arrangement={activeId}
								aria-label="Layout"
								render={
									<Button
										type="button"
										variant="ghost"
										size="sm"
										className="gap-1.5 px-2 [-webkit-app-region:no-drag]"
										disabled={pending}
									/>
								}
							/>
						}
					>
						<TriggerIcon className="size-3.5" data-qa-id="chat-layouts-menu-icon" aria-hidden />
						<ChevronDownIcon data-icon="inline-end" aria-hidden />
					</TooltipTrigger>
					<TooltipContent side="bottom" data-qa-id="chat-layouts-menu-tooltip">
						{triggerTooltip}
					</TooltipContent>
				</Tooltip>
				<DropdownMenuContent
					align="end"
					className={showArrangements ? "min-w-56" : undefined}
					data-qa-id="chat-layouts-menu-content"
				>
					{showArrangements ? (
						<ArrangementSection
							options={arrangementOptions}
							activeId={activeId}
							disabled={pending}
							onSelect={selectArrangement}
						/>
					) : null}
					{showPresets ? (
						<>
							{showArrangements ? <DropdownMenuSeparator /> : null}
							<DropdownMenuGroup>
								<DropdownMenuLabel>Saved layouts</DropdownMenuLabel>
								{presets.length === 0 ? (
									<DropdownMenuItem disabled>No layouts yet</DropdownMenuItem>
								) : null}
								{presets.map((preset) => (
									<DropdownMenuItem
										key={preset.id}
										data-qa-id={`chat-layout-apply-${preset.id}`}
										aria-label={`Apply ${preset.name}`}
										aria-description={
											defaultPresetId === preset.id ? "Default layout for new sessions" : undefined
										}
										disabled={pending}
										onClick={() => apply(preset)}
									>
										<span className="min-w-0 flex-1 truncate">{preset.name}</span>
										{defaultPresetId === preset.id ? (
											<Badge variant="secondary">Default</Badge>
										) : null}
									</DropdownMenuItem>
								))}
							</DropdownMenuGroup>
							<DropdownMenuSeparator />
							<DropdownMenuGroup>
								<DropdownMenuItem
									data-qa-id="chat-layout-save-current"
									disabled={pending}
									onClick={() => {
										void openSave();
									}}
								>
									Save current layout
								</DropdownMenuItem>
								<DropdownMenuItem
									data-qa-id="chat-layout-manage"
									disabled={pending}
									onClick={() => {
										action.setError(null);
										setManaging(true);
									}}
								>
									Manage layouts
								</DropdownMenuItem>
							</DropdownMenuGroup>
						</>
					) : null}
				</DropdownMenuContent>
			</DropdownMenu>
			{showPresets && methods ? (
				<>
					<Dialog
						open={managing && !snapshot && !deleting}
						onOpenChange={(open) => {
							if (!open && !pending) closeManage();
						}}
					>
						<DialogContent
							className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
							showCloseButton={!pending}
						>
							<DialogHeader>
								<DialogTitle>Manage layouts</DialogTitle>
								<DialogDescription>
									The default layout is used for new sessions. Existing sessions are unchanged.
								</DialogDescription>
							</DialogHeader>
							<div className="flex max-h-80 flex-col gap-1 overflow-y-auto">
								{presets.length === 0 ? (
									<Empty>
										<EmptyHeader>
											<EmptyTitle>No layouts yet</EmptyTitle>
										</EmptyHeader>
									</Empty>
								) : null}
								<ItemGroup>
									{presets.map((preset) => {
										const isDefault = defaultPresetId === preset.id;
										const defaultLabel = isDefault
											? "Clear default layout"
											: `Set ${preset.name} as default`;
										return (
											<Item
												key={preset.id}
												role="listitem"
												variant="outline"
												size="sm"
												className="sm:flex-nowrap"
											>
												<ItemMedia variant="icon" className="text-muted-foreground">
													<Tooltip>
														<TooltipTrigger
															render={
																<Button
																	type="button"
																	variant="ghost"
																	size="icon-sm"
																	aria-label={defaultLabel}
																	aria-pressed={isDefault}
																	data-qa-id={`chat-layout-set-default-${preset.id}`}
																	disabled={pending}
																	onClick={() =>
																		action.run(
																			() =>
																				methods.setDefault({
																					id: isDefault ? null : preset.id,
																				}),
																			() =>
																				track("layout-preset-default-changed", {
																					cleared: isDefault,
																				}),
																		)
																	}
																/>
															}
														>
															<StarIcon
																aria-hidden
																className={cn(isDefault && "fill-current text-yellow-500")}
															/>
														</TooltipTrigger>
														<TooltipContent>{defaultLabel}</TooltipContent>
													</Tooltip>
												</ItemMedia>
												<ItemContent className="min-w-0">
													{renaming?.id === preset.id ? (
														<form
															onSubmit={(event) => {
																event.preventDefault();
																if (pending || !name.trim()) return;
																action.run(
																	() => methods.rename({ id: preset.id, name: name.trim() }),
																	() => setRenaming(null),
																);
															}}
														>
															<Field orientation="horizontal">
																<Input
																	aria-label="Layout name"
																	data-qa-id="chat-layout-name"
																	className="h-7"
																	value={name}
																	onChange={(event) => setName(event.target.value)}
																	maxLength={100}
																	disabled={pending}
																	autoFocus
																	onFocus={(event) => event.target.select()}
																	onKeyDown={(event) => {
																		if (event.key !== "Escape") return;
																		event.preventDefault();
																		event.stopPropagation();
																		if (!pending) cancelRename();
																	}}
																/>
																<Button
																	type="submit"
																	variant="ghost"
																	size="icon-sm"
																	aria-label="Save name"
																	data-qa-id="chat-layout-rename-save"
																	disabled={pending || !name.trim()}
																>
																	<CheckIcon />
																</Button>
																<LayoutAction
																	label="Cancel rename"
																	qaId="chat-layout-rename-cancel"
																	disabled={pending}
																	onClick={cancelRename}
																>
																	<XIcon />
																</LayoutAction>
															</Field>
														</form>
													) : (
														<ItemTitle className="max-w-full">
															<span className="truncate">{preset.name}</span>
														</ItemTitle>
													)}
												</ItemContent>
												{renaming?.id !== preset.id ? (
													<ItemActions className="ml-auto gap-1">
														<LayoutAction
															disabled={pending || renaming !== null}
															label={`Update ${preset.name} from current layout`}
															qaId={`chat-layout-update-${preset.id}`}
															onClick={() => {
																void openSave(preset);
															}}
														>
															<SaveIcon />
														</LayoutAction>
														<LayoutAction
															disabled={pending || renaming !== null}
															label={`Rename ${preset.name}`}
															qaId={`chat-layout-rename-${preset.id}`}
															onClick={() => {
																action.setError(null);
																setRenaming(preset);
																setName(preset.name);
															}}
														>
															<PencilIcon />
														</LayoutAction>
														<LayoutAction
															destructive
															disabled={pending || renaming !== null}
															label={`Delete ${preset.name}`}
															qaId={`chat-layout-delete-${preset.id}`}
															onClick={() => {
																action.setError(null);
																setDeleting(preset);
															}}
														>
															<Trash2Icon />
														</LayoutAction>
													</ItemActions>
												) : null}
											</Item>
										);
									})}
								</ItemGroup>
							</div>
							{errorAlert}
							{pending ? <p role="status">Updating layouts...</p> : null}
							<DialogFooter>
								<Button
									data-qa-id="chat-layout-manage-close"
									variant="outline"
									disabled={pending}
									onClick={closeManage}
								>
									Done
								</Button>
							</DialogFooter>
						</DialogContent>
					</Dialog>
					<AlertDialog
						open={confirming !== null}
						onOpenChange={(open) => {
							if (!open && !pending) {
								setConfirming(null);
								action.setError(null);
							}
						}}
					>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>Apply {confirming?.preset.name}?</AlertDialogTitle>
								<AlertDialogDescription render={<div />} className="space-y-2">
									{confirming ? (
										<ClosingPanes
											panes={confirming.closing}
											reopens={reopens}
											titleOf={(pane) =>
												paneTitle(pane, implementationOf(kinds.byKey.get(pane.kind)))
											}
										/>
									) : null}
								</AlertDialogDescription>
							</AlertDialogHeader>
							{errorAlert}
							<AlertDialogFooter>
								<AlertDialogCancel data-qa-id="chat-layout-apply-cancel" disabled={pending}>
									Cancel
								</AlertDialogCancel>
								<AlertDialogAction
									data-qa-id="chat-layout-apply-confirm"
									disabled={pending}
									onClick={() => {
										if (confirming) applyNow(confirming.preset, () => setConfirming(null));
									}}
								>
									{pending ? "Applying..." : "Apply layout"}
								</AlertDialogAction>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>
					<AlertDialog
						open={deleting !== null}
						onOpenChange={(open) => {
							if (!open && !pending) {
								setDeleting(null);
								action.setError(null);
							}
						}}
					>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
								<AlertDialogDescription>
									This removes the saved layout, not its sessions or resources. This cannot be
									undone.
								</AlertDialogDescription>
							</AlertDialogHeader>
							{errorAlert}
							<AlertDialogFooter>
								<AlertDialogCancel data-qa-id="chat-layout-delete-cancel" disabled={pending}>
									Cancel
								</AlertDialogCancel>
								<AlertDialogAction
									variant="destructive"
									data-qa-id="chat-layout-delete-confirm"
									disabled={pending}
									onClick={() => {
										if (deleting) {
											action.run(
												() => methods.remove({ id: deleting.id }),
												() => {
													setDeleting(null);
													track("layout-preset-removed");
												},
											);
										}
									}}
								>
									{pending ? "Deleting..." : "Delete layout"}
								</AlertDialogAction>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>
					<Dialog
						open={snapshot !== null}
						onOpenChange={(open) => {
							if (!open && !pending) closeSave();
						}}
					>
						<DialogContent
							showCloseButton={!pending}
							className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
						>
							<form
								className="contents"
								onSubmit={(event) => {
									event.preventDefault();
									if (!name.trim() || pending || !snapshot) return;
									const saved = {
										isUpdate: updating !== null,
										makeDefault: !updating && makeDefault,
										paneCount: snapshot.template.slots.length,
									};
									action.run(
										() =>
											methods.save({
												...(updating ? { id: updating.id } : { makeDefault }),
												name: name.trim(),
												template: snapshot.template,
											}),
										() => {
											setSnapshot(null);
											track("layout-preset-saved", saved);
										},
									);
								}}
							>
								<DialogHeader>
									<DialogTitle>
										{updating ? `Update ${updating.name}` : "Save current layout"}
									</DialogTitle>
									<DialogDescription>
										{updating
											? "Replace the saved layout with the current pane positions. The default setting is unchanged."
											: "Save pane positions for reuse. Chat content and open resources are not saved."}
									</DialogDescription>
								</DialogHeader>
								{!updating ? (
									<FieldGroup>
										<Field>
											<FieldLabel htmlFor={`${fieldId}-name`}>Layout name</FieldLabel>
											<Input
												id={`${fieldId}-name`}
												data-qa-id="chat-layout-name"
												value={name}
												onChange={(event) => setName(event.target.value)}
												maxLength={100}
												disabled={pending}
												autoFocus
											/>
										</Field>
										<Field orientation="horizontal">
											<Checkbox
												id={`${fieldId}-default`}
												data-qa-id="chat-layout-default"
												checked={makeDefault}
												onCheckedChange={setMakeDefault}
												disabled={pending}
											/>
											<FieldLabel htmlFor={`${fieldId}-default`}>
												Use as default for new sessions
											</FieldLabel>
										</Field>
									</FieldGroup>
								) : null}
								{snapshot?.omittedTitles.length ? (
									<Alert>
										<AlertTitle>Some panes will not be saved</AlertTitle>
										<AlertDescription>
											{snapshot.omittedTitles.join(", ")} cannot be recreated in a new session and
											will be omitted.
										</AlertDescription>
									</Alert>
								) : null}
								{errorAlert}
								<DialogFooter>
									<Button
										type="button"
										variant="outline"
										data-qa-id="chat-layout-save-cancel"
										disabled={pending}
										onClick={closeSave}
									>
										Cancel
									</Button>
									<Button
										type="submit"
										data-qa-id="chat-layout-save"
										disabled={pending || !name.trim()}
									>
										{pending ? "Saving..." : updating ? "Update layout" : "Save layout"}
									</Button>
								</DialogFooter>
							</form>
						</DialogContent>
					</Dialog>
				</>
			) : null}
		</>
	);
}
