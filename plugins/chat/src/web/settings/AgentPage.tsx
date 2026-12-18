import {
	ArrowLeftIcon,
	ChevronDownIcon,
	CopyIcon,
	EllipsisVerticalIcon,
	MinusIcon,
	PlusIcon,
	ShieldIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	WorkspaceConfig,
	Workspaces,
	type WorkspacesState,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { useSettingsBreadcrumbs } from "@kilo-desktop/ui/components/settings-page-header";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@kilo-desktop/ui/components/collapsible";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { Input } from "@kilo-desktop/ui/components/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@kilo-desktop/ui/components/select";
import { Slider } from "@kilo-desktop/ui/components/slider";
import { Switch } from "@kilo-desktop/ui/components/switch";
import { Textarea } from "@kilo-desktop/ui/components/textarea";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { agentAppearance } from "../selection/agent-catalog";
import { useModelCatalog } from "../selection/composer-selection";
import { getModelEfforts } from "../selection/model-selector";
import { SettingsModelPicker } from "../selection/SettingsModelPicker";
import { ACCESS_LABELS, permissionFor, type AgentAccess } from "./agent-access";
import type { LibraryAgent } from "./agent-library";
import type { AgentChanges } from "./useAgentLibrary";

export type AgentSection = "mine" | "organization" | "builtIn";

/** Response style presets, as temperatures. */
const STYLES = [
	{ label: "Focused", temperature: 0.2 },
	{ label: "Balanced", temperature: 0.5 },
	{ label: "Creative", temperature: 0.8 },
] as const;
const DEFAULT_EFFORT = "__default__";
const selectWorkspaces = (state: WorkspacesState) => state.workspaces.length;

/**
 * Settings → Agents → one agent: its finer controls. My agents save as each
 * control changes (text when its field is left), into the agent's file; the
 * organization's and Kilo's built-ins are shown read-only, to duplicate.
 * Disabled is the app's switch (every workspace in Kilo Desktop).
 */
export function AgentPage({
	agent,
	section,
	onBack,
	onChange,
	onSetDisabled,
	onDuplicate,
	onDelete,
}: {
	agent: LibraryAgent;
	section: AgentSection;
	onBack(): void;
	onChange(changes: AgentChanges): Promise<void>;
	onSetDisabled(off: boolean): Promise<void>;
	onDuplicate(): void;
	onDelete(): void;
}) {
	const editable = section === "mine";
	const [error, setError] = useState<string | null>(null);
	const save = (action: () => Promise<void>) => {
		setError(null);
		action().catch((reason: unknown) =>
			setError(reason instanceof Error && reason.message ? reason.message : "Could not save."),
		);
	};
	const change = (changes: AgentChanges) => save(() => onChange(changes));
	const appearance = agentAppearance(agent.name, agent.color);
	const Icon = section === "organization" ? ShieldIcon : appearance.icon;
	// In the Settings modal: "Agents › <name>", where Agents leads back to the list.
	useSettingsBreadcrumbs([{ label: agent.displayName }], { onSectionSelect: onBack });

	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="agent-page">
			<header className="flex items-start gap-3">
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					aria-label="Back to agents"
					onClick={onBack}
				>
					<ArrowLeftIcon />
				</Button>
				<span
					className="flex size-10 shrink-0 items-center justify-center rounded-lg border [&>svg]:size-5"
					style={appearance.color ? { color: appearance.color } : undefined}
				>
					<Icon aria-hidden />
				</span>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<h1 className="text-base font-medium">{agent.displayName}</h1>
					<Subtitle agent={agent} section={section} />
				</div>
				<DropdownMenu>
					<DropdownMenuTrigger
						render={<Button type="button" variant="ghost" size="icon-sm" />}
						aria-label={`${agent.displayName} actions`}
					>
						<EllipsisVerticalIcon />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-48">
						<DropdownMenuItem onClick={onDuplicate}>
							<CopyIcon />
							Duplicate
						</DropdownMenuItem>
						{editable ? (
							<>
								<DropdownMenuSeparator />
								<DropdownMenuItem variant="destructive" onClick={onDelete}>
									<Trash2Icon />
									Delete…
								</DropdownMenuItem>
							</>
						) : null}
					</DropdownMenuContent>
				</DropdownMenu>
			</header>
			{error ? <FieldError>{error}</FieldError> : null}

			<Group title="Model">
				<Row title="Model" description={agent.model ? undefined : "Uses your default model"}>
					<div className="w-60">
						<SettingsModelPicker
							aria-label="Model"
							value={agent.model ?? null}
							disabled={!editable}
							onChange={(model) => change({ model, variant: null })}
						/>
					</div>
				</Row>
				<EffortRow agent={agent} disabled={!editable} onChange={(variant) => change({ variant })} />
			</Group>

			<WhereItCanWrite
				agent={agent}
				disabled={!editable}
				onChange={(access, paths) => change({ permission: permissionFor(access, paths) })}
			/>

			<Group title="Instructions">
				<div className="flex flex-col gap-3 p-3">
					<LabeledText
						label="When to use it"
						hint="Orchestrator reads this to decide when to hand work to this agent."
						value={agent.description ?? ""}
						disabled={!editable}
						onCommit={(description) =>
							description.trim() && change({ description: description.trim() })
						}
					/>
					<LabeledText
						label="Prompt"
						multiline
						value={agent.prompt ?? ""}
						disabled={!editable}
						onCommit={(prompt) => prompt.trim() && change({ prompt })}
					/>
				</div>
			</Group>

			<Group title="Limits and tuning" description="Most agents work well with the defaults">
				<Row
					title="Step limit"
					description="Stop after this many tool rounds and summarize what's left"
				>
					<StepLimit
						value={agent.steps}
						disabled={!editable}
						onChange={(steps) => change({ steps })}
					/>
				</Row>
				<Row
					title="Response style"
					description="Focused repeats reliably; Creative explores more options"
				>
					<Segmented
						label="Response style"
						options={STYLES.map((style) => style.label)}
						value={STYLES.find((style) => style.temperature === agent.temperature)?.label}
						disabled={!editable}
						onChange={(label) => {
							const style = STYLES.find((entry) => entry.label === label);
							if (style) change({ temperature: style.temperature });
						}}
					/>
				</Row>
				<Row
					title="Let other agents call it"
					description="Orchestrator and other agents can hand work to it"
				>
					<Switch
						aria-label="Let other agents call it"
						checked={agent.mode !== "primary"}
						disabled={!editable}
						onCheckedChange={(on) => change({ mode: on ? "all" : "primary" })}
					/>
				</Row>
				<MoreOptions
					agent={agent}
					editable={editable}
					onTemperature={(temperature) => change({ temperature })}
					onHidden={(hidden) => change({ hidden: hidden ? true : null })}
					onDisabled={(off) => save(() => onSetDisabled(off))}
				/>
			</Group>
		</div>
	);
}

function Subtitle({ agent, section }: { agent: LibraryAgent; section: AgentSection }) {
	const config = useDomainObject(WorkspaceConfig);
	const total = useDomainObjectState(Workspaces, selectWorkspaces) ?? 0;
	const [off, setOff] = useState<number | null>(null);
	useEffect(() => {
		if (!config) return;
		let current = true;
		config.methods
			.agentDisabledIn({ name: agent.name })
			.then((result) => current && setOff(result.workspaceIds.length))
			.catch(() => undefined);
		return () => {
			current = false;
		};
	}, [config, agent.name]);
	const used = off === null || total === 0 ? null : total - off;
	const usedText = used === null ? null : `used in ${used} workspace${used === 1 ? "" : "s"}`;
	const parts =
		section === "mine"
			? ["Mine", usedText, "changes here apply everywhere it's used"]
			: section === "organization"
				? ["From Anaconda", usedText, "duplicate it to make your own version"]
				: ["Built-in", usedText, "duplicate it to make your own version"];
	return (
		<span className="text-muted-foreground text-[13px]">
			{(agent.disabled ? [...parts.slice(0, 1), "disabled in Kilo Desktop"] : parts)
				.filter(Boolean)
				.join(" · ")}
		</span>
	);
}

function Group({
	title,
	description,
	children,
}: {
	title: string;
	description?: string;
	children: ReactNode;
}) {
	return (
		<section className="flex flex-col gap-3" aria-label={title}>
			<div className="flex flex-col gap-0.5">
				<h2 className="text-sm font-medium">{title}</h2>
				{description ? <p className="text-muted-foreground text-[13px]">{description}</p> : null}
			</div>
			<div className="bg-card divide-border divide-y overflow-hidden rounded-lg border">
				{children}
			</div>
		</section>
	);
}

function Row({
	title,
	description,
	children,
}: {
	title: string;
	description?: string | undefined;
	children: ReactNode;
}) {
	return (
		<div className="flex min-h-14 items-center gap-4 px-3 py-2.5">
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="text-sm font-medium">{title}</span>
				{description ? <span className="text-muted-foreground text-xs">{description}</span> : null}
			</div>
			{children}
		</div>
	);
}

function EffortRow({
	agent,
	disabled,
	onChange,
}: {
	agent: LibraryAgent;
	disabled: boolean;
	onChange(variant: string | null): void;
}) {
	const { catalog } = useModelCatalog();
	const model = agent.model ? catalog?.models.find((entry) => entry.id === agent.model) : undefined;
	const efforts = getModelEfforts(model);
	if (!efforts || efforts.length === 0) return null;
	const items = [
		{ value: DEFAULT_EFFORT, label: "Default" },
		...efforts.map((effort) => ({ value: effort.id, label: effort.name })),
	];
	return (
		<Row title="Reasoning effort">
			<Select
				value={agent.variant ?? DEFAULT_EFFORT}
				items={items}
				disabled={disabled}
				onValueChange={(next) => next && onChange(next === DEFAULT_EFFORT ? null : String(next))}
			>
				<SelectTrigger aria-label="Reasoning effort" className="w-60">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{items.map((item) => (
						<SelectItem key={item.value} value={item.value}>
							{item.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</Row>
	);
}

type PathRow = { readonly id: string; readonly path: string };
let nextPathRow = 0;
/** Path fields with ids that survive edits, so typing never jumps between fields. */
const pathRows = (paths: readonly string[]): PathRow[] =>
	paths.map((path) => ({ id: `path-${(nextPathRow += 1)}`, path }));

function WhereItCanWrite({
	agent,
	disabled,
	onChange,
}: {
	agent: LibraryAgent;
	disabled: boolean;
	onChange(access: AgentAccess, paths: readonly string[]): void;
}) {
	const [paths, setPaths] = useState<PathRow[]>(() => pathRows(agent.paths));
	// Follow the saved paths when they change (after a save, or Kilo reloading).
	const [savedPaths, setSavedPaths] = useState(agent.paths);
	if (savedPaths !== agent.paths) {
		setSavedPaths(agent.paths);
		setPaths(pathRows(agent.paths));
	}
	const commit = (next: readonly PathRow[]) => {
		const cleaned = next.map((row) => row.path.trim()).filter(Boolean);
		if (cleaned.length > 0) onChange("some-paths", cleaned);
		else onChange("read-only", []);
	};
	return (
		<section className="flex flex-col gap-3" aria-label="Where it can write">
			<div className="flex items-end gap-4">
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<h2 className="text-sm font-medium">Where it can write</h2>
					<p className="text-muted-foreground text-[13px]">
						{agent.access === "full"
							? "Anywhere, and it runs commands without asking"
							: "Everything else is read-only for this agent"}
					</p>
				</div>
				<Segmented
					label="What it can do"
					options={Object.values(ACCESS_LABELS)}
					value={ACCESS_LABELS[agent.access]}
					disabled={disabled}
					onChange={(label) => {
						const access = (Object.keys(ACCESS_LABELS) as AgentAccess[]).find(
							(key) => ACCESS_LABELS[key] === label,
						)!;
						if (access === "some-paths") setPaths(paths.length > 0 ? paths : pathRows([""]));
						else onChange(access, []);
					}}
				/>
			</div>
			{agent.access === "some-paths" || (paths.length > 0 && paths.every((row) => !row.path)) ? (
				<div className="bg-card flex flex-col gap-1.5 rounded-lg border p-3">
					{paths.map((row, index) => (
						<div key={row.id} className="relative">
							<Input
								aria-label={`Path ${index + 1}`}
								value={row.path}
								disabled={disabled}
								placeholder="plans/**"
								onChange={(event) =>
									setPaths(
										paths.map((entry) =>
											entry.id === row.id ? { ...entry, path: event.target.value } : entry,
										),
									)
								}
								onBlur={() => commit(paths)}
								className="pr-8 font-mono text-xs"
							/>
							{disabled ? null : (
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									aria-label={`Remove ${row.path || "path"}`}
									className="absolute top-1/2 right-1 -translate-y-1/2"
									onClick={() => {
										const next = paths.filter((entry) => entry.id !== row.id);
										setPaths(next);
										commit(next);
									}}
								>
									<XIcon />
								</Button>
							)}
						</div>
					))}
					{disabled ? null : (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="self-start"
							onClick={() => setPaths([...paths, ...pathRows([""])])}
						>
							<PlusIcon data-icon="inline-start" aria-hidden />
							Add path
						</Button>
					)}
				</div>
			) : null}
		</section>
	);
}

function LabeledText({
	label,
	hint,
	value,
	multiline = false,
	disabled,
	onCommit,
}: {
	label: string;
	hint?: string;
	value: string;
	multiline?: boolean;
	disabled: boolean;
	onCommit(value: string): void;
}) {
	const [draft, setDraft] = useState(value);
	const [saved, setSaved] = useState(value);
	if (saved !== value) {
		setSaved(value);
		setDraft(value);
	}
	const id = `agent-page-${label.toLowerCase().replace(/\W+/g, "-")}`;
	const commit = () => {
		if (draft !== value) onCommit(draft);
	};
	return (
		<div className="flex flex-col gap-1.5">
			<label htmlFor={id} className="text-xs font-medium">
				{label}
			</label>
			{multiline ? (
				<Textarea
					id={id}
					value={draft}
					disabled={disabled}
					onChange={(event) => setDraft(event.target.value)}
					onBlur={commit}
					className="min-h-28 font-mono text-xs"
				/>
			) : (
				<Input
					id={id}
					value={draft}
					disabled={disabled}
					onChange={(event) => setDraft(event.target.value)}
					onBlur={commit}
				/>
			)}
			{hint ? <span className="text-muted-foreground text-xs">{hint}</span> : null}
		</div>
	);
}

function StepLimit({
	value,
	disabled,
	onChange,
}: {
	value: number | undefined;
	disabled: boolean;
	onChange(steps: number | null): void;
}) {
	return (
		<div
			className="flex h-8 shrink-0 items-center rounded-lg border"
			role="group"
			aria-label="Step limit"
		>
			<button
				type="button"
				aria-label="Fewer steps"
				disabled={disabled || value === undefined}
				onClick={() => onChange(value === undefined || value <= 5 ? null : value - 5)}
				className="hover:bg-state-hover flex h-full w-8 items-center justify-center border-r disabled:opacity-40"
			>
				<MinusIcon className="size-3.5" aria-hidden />
			</button>
			<span className="min-w-20 px-2 text-center text-[13px] tabular-nums">
				{value === undefined ? "No limit" : `${value} steps`}
			</span>
			<button
				type="button"
				aria-label="More steps"
				disabled={disabled}
				onClick={() => onChange(value === undefined ? 20 : value + 5)}
				className="hover:bg-state-hover flex h-full w-8 items-center justify-center border-l disabled:opacity-40"
			>
				<PlusIcon className="size-3.5" aria-hidden />
			</button>
		</div>
	);
}

/** One choice of a few, as a track with the chosen one raised (as on the New agent form). */
function Segmented({
	label,
	options,
	value,
	disabled,
	onChange,
}: {
	label: string;
	options: readonly string[];
	value: string | undefined;
	disabled: boolean;
	onChange(value: string): void;
}) {
	return (
		<div
			role="radiogroup"
			aria-label={label}
			className="flex h-8 shrink-0 rounded-lg bg-white/5 p-0.75"
		>
			{options.map((option) => (
				<button
					key={option}
					type="button"
					role="radio"
					aria-checked={value === option}
					disabled={disabled}
					onClick={() => onChange(option)}
					className={cn(
						"flex items-center rounded-[7px] px-2.5 text-xs transition-colors disabled:cursor-not-allowed",
						value === option
							? "bg-muted text-foreground font-medium"
							: "text-muted-foreground enabled:hover:text-foreground",
					)}
				>
					{option}
				</button>
			))}
		</div>
	);
}

function MoreOptions({
	agent,
	editable,
	onTemperature,
	onHidden,
	onDisabled,
}: {
	agent: LibraryAgent;
	editable: boolean;
	onTemperature(temperature: number | null): void;
	onHidden(hidden: boolean): void;
	onDisabled(off: boolean): void;
}) {
	const [temperature, setTemperature] = useState(agent.temperature ?? 0.5);
	const [savedTemperature, setSavedTemperature] = useState(agent.temperature);
	if (savedTemperature !== agent.temperature) {
		setSavedTemperature(agent.temperature);
		setTemperature(agent.temperature ?? 0.5);
	}
	return (
		<Collapsible>
			<CollapsibleTrigger className="hover:bg-state-hover group flex h-10 w-full items-center gap-1.5 px-3 text-[13px] font-medium">
				<ChevronDownIcon
					className="size-3.5 -rotate-90 transition-transform group-data-[panel-open]:rotate-0"
					aria-hidden
				/>
				More options
				<span className="text-muted-foreground ml-auto text-xs font-normal">
					Some models ignore temperature
				</span>
			</CollapsibleTrigger>
			<CollapsibleContent className="divide-border divide-y border-t">
				<div className="flex items-center gap-4 py-2.5 pr-3 pl-8">
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="text-sm font-medium">Temperature</span>
						<span className="text-muted-foreground text-xs">
							How much the agent's answers vary from run to run. Set by Response style unless
							changed here
						</span>
					</div>
					<div className="flex w-60 shrink-0 flex-col gap-1.5 pt-7">
						<Slider
							aria-label="Temperature"
							min={0}
							max={1}
							step={0.05}
							value={temperature}
							disabled={!editable}
							showRange={false}
							trackClassName="h-1.5! bg-linear-to-r from-green-400 via-amber-400 to-red-400"
							thumbClassName="size-4 border-0 bg-foreground shadow-[0_0_0_3px_var(--color-card),0_1px_3px_rgb(0_0_0/0.5)]"
							formatValue={(value) => value.toFixed(2).replace(/0$/, "")}
							onValueChange={(next) => setTemperature(Array.isArray(next) ? next[0]! : next)}
							onValueCommitted={(next) => onTemperature(Array.isArray(next) ? next[0]! : next)}
						/>
						<div className="text-muted-foreground flex justify-between text-[11px] leading-3.5">
							<span>0 · Predictable</span>
							<span>Varied · 1</span>
						</div>
					</div>
				</div>
				<div className="flex items-center gap-4 py-2.5 pr-3 pl-8">
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="text-sm font-medium">Hidden</span>
						<span className="text-muted-foreground text-xs">
							Leave it out of the agent picker. Other agents can still call it
						</span>
					</div>
					<Switch
						aria-label="Hidden"
						checked={agent.hidden}
						disabled={!editable}
						onCheckedChange={onHidden}
					/>
				</div>
				<div className="flex items-center gap-4 py-2.5 pr-3 pl-8">
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="text-sm font-medium">Disabled</span>
						<span className="text-muted-foreground text-xs">
							Turn the agent off in every workspace in Kilo Desktop, without deleting it
						</span>
					</div>
					<Switch aria-label="Disabled" checked={agent.disabled} onCheckedChange={onDisabled} />
				</div>
			</CollapsibleContent>
		</Collapsible>
	);
}
