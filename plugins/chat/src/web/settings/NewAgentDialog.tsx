import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
	CheckIcon,
	CopyIcon,
	FileIcon,
	SearchIcon,
	ShieldIcon,
	SparkleIcon,
	SparklesIcon,
	type LucideIcon,
} from "lucide-react";
import { useState, type FormEvent } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Generation, KiloServer } from "@kilo-desktop/plugin-core/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@kilo-desktop/ui/components/dialog";
import { FieldDescription, FieldError, FieldLabel } from "@kilo-desktop/ui/components/field";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { Textarea } from "@kilo-desktop/ui/components/textarea";
import { WizardStepIndicator } from "@kilo-desktop/ui/components/wizard-step-indicator";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { agentAppearance } from "../selection/agent-catalog";
import { parsePaths } from "./agent-access";
import { AgentCreatedStep, useCanChooseWorkspaces } from "./AgentCreatedStep";
import { AgentForm, type AgentFields } from "./AgentForm";
import { newAgentId, type AgentLibrary, type LibraryAgent } from "./agent-library";
import { DRAFT_SCHEMA, DRAFT_SYSTEM, draftFromAnswer } from "./draft-agent";
import { AGENT_LIBRARY_KEY, type AgentDraft } from "./useAgentLibrary";

type Start = "describe" | "copy" | "blank";
type Step = "start" | "review" | "created";

const STEPS = [
	{ id: "start", label: "How to start" },
	{ id: "review", label: "Review" },
] as const;

const STARTS: ReadonlyArray<{ id: Start; label: string; icon: LucideIcon }> = [
	{ id: "describe", label: "Describe it", icon: SparkleIcon },
	{ id: "copy", label: "Start from an agent", icon: CopyIcon },
	{ id: "blank", label: "Start blank", icon: FileIcon },
];

const BLANK: AgentFields = {
	title: "",
	description: "",
	prompt: "",
	mode: "all",
	model: null,
	color: null,
	access: "read-only",
	pathsText: "",
};

export function fieldsFrom(agent: LibraryAgent, copy: boolean): AgentFields {
	return {
		title: copy ? `${agent.displayName} copy` : agent.displayName,
		description: agent.description ?? "",
		prompt: agent.prompt ?? "",
		mode: agent.mode,
		model: agent.model ?? null,
		color: agent.color ?? null,
		access: agent.access,
		pathsText: agent.paths.join("\n"),
	};
}

export function draftOf(fields: AgentFields, name: string): AgentDraft {
	return {
		name,
		description: fields.description.trim(),
		prompt: fields.prompt.trim(),
		mode: fields.mode,
		model: fields.model,
		color: fields.color,
		access: fields.access,
		paths: parsePaths(fields.pathsText),
	};
}

export const isComplete = (fields: AgentFields) =>
	fields.title.trim() !== "" &&
	fields.description.trim() !== "" &&
	fields.prompt.trim() !== "" &&
	(fields.access !== "some-paths" || parsePaths(fields.pathsText).length > 0);

/**
 * New agent: pick how to start (describe it and let Kilo draft it, copy an
 * existing agent, or start blank), then review every field and create it.
 * Kilo's draft is a one-off structured answer (kilo.core's Generation); it
 * only fills the form, nothing is saved before Create agent.
 */
export function NewAgentDialog({
	library,
	takenNames,
	initialCopy,
	onSave,
	onShare,
	onCreated,
	onClose,
}: {
	library: AgentLibrary;
	takenNames: readonly string[];
	/** Opens straight on reviewing a copy (Duplicate in an agent's menu). */
	initialCopy?: LibraryAgent;
	onSave(draft: AgentDraft): Promise<void>;
	/** Saves a copy into a workspace folder's repo, from the confirmation. */
	onShare(draft: AgentDraft, folder: string): Promise<void>;
	/** The agent was created: its name, and what to confirm to the person. */
	onCreated?(name: string, message: string): void;
	onClose(): void;
}) {
	const generation = useDomainObject(Generation);
	const server = useDomainObject(KiloServer);
	const [step, setStep] = useState<Step>(initialCopy ? "review" : "start");
	const [start, setStart] = useState<Start>(initialCopy ? "copy" : "describe");
	const [description, setDescription] = useState("");
	const [source, setSource] = useState<LibraryAgent | undefined>(initialCopy);
	const [fields, setFields] = useState<AgentFields>(
		initialCopy ? fieldsFrom(initialCopy, true) : BLANK,
	);
	const [drafted, setDrafted] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [created, setCreated] = useState<AgentDraft | null>(null);
	const canChooseWorkspaces = useCanChooseWorkspaces();
	const name = created?.name ?? newAgentId(fields.title, takenNames);

	const draft = async () => {
		if (!generation || !server) throw new Error("Kilo isn't available to draft the agent.");
		const connection = await server.methods.connect(undefined);
		const answer = await generation.methods.generate({
			directory: connection.globalDirectory,
			title: "Draft an agent",
			system: DRAFT_SYSTEM,
			prompt: description.trim(),
			schema: DRAFT_SCHEMA,
		});
		const result = draftFromAnswer(answer);
		setFields({ ...BLANK, ...result, pathsText: result.paths.join("\n") });
		setDrafted(true);
	};

	// Drafting and creating run one at a time; `busy` covers both.
	const queryClient = useQueryClient();
	const action = useMutation({
		mutationFn: (work: () => Promise<void>) => work(),
		// Creating adds an agent; read the library again either way.
		onSettled: () => queryClient.invalidateQueries({ queryKey: AGENT_LIBRARY_KEY }),
	});
	const busy = action.isPending;
	const run = (work: () => Promise<void>) => {
		setError(null);
		return action.mutateAsync(work).then(
			() => true,
			(reason: unknown) => {
				setError(
					reason instanceof Error && reason.message ? reason.message : "Something went wrong.",
				);
				return false;
			},
		);
	};

	const next = async (event: FormEvent) => {
		event.preventDefault();
		if (step === "review") {
			const saved = draftOf(fields, name);
			if (!isComplete(fields) || !(await run(() => onSave(saved)))) return;
			if (!canChooseWorkspaces) {
				onCreated?.(saved.name, `${fields.title.trim()} created`);
				return onClose();
			}
			setCreated(saved);
			setStep("created");
			return;
		}
		if (start === "describe") {
			if (await run(draft)) setStep("review");
		} else {
			setFields(start === "copy" && source ? fieldsFrom(source, true) : BLANK);
			setDrafted(false);
			setStep("review");
		}
	};

	const canContinue =
		step === "review"
			? isComplete(fields)
			: start === "describe"
				? description.trim() !== ""
				: start === "copy"
					? source !== undefined
					: true;
	const primaryLabel =
		step === "review"
			? "Create agent"
			: start === "describe"
				? "Draft agent"
				: start === "copy"
					? source
						? `Copy ${source.displayName}`
						: "Copy agent"
					: "Continue";

	return (
		<Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
			<DialogContent
				className={cn("gap-0 p-0", step === "created" ? "sm:max-w-md" : "sm:max-w-2xl")}
				data-qa-id="new-agent-dialog"
				showCloseButton={false}
			>
				{step === "created" && created ? (
					<AgentCreatedStep
						name={created.name}
						displayName={fields.title.trim()}
						onShare={(folder) => onShare(created, folder)}
						onDone={(workspacesOn) => {
							const title = fields.title.trim();
							onCreated?.(
								created.name,
								workspacesOn === 0
									? `${title} created. It's off in every workspace.`
									: `${title} created and added to ${workspacesOn} workspace${workspacesOn === 1 ? "" : "s"}`,
							);
							onClose();
						}}
					/>
				) : (
					<form onSubmit={(event) => void next(event)}>
						<DialogHeader className="flex-row items-center justify-between gap-4 px-4 pt-4 pb-3">
							<DialogTitle>
								{step === "review" && drafted ? "New agent · Review the draft" : "New agent"}
							</DialogTitle>
							<div>
								<WizardStepIndicator
									steps={STEPS}
									currentStep={step}
									busy={busy}
									qaPrefix="new-agent"
									canSelect={(id) => id === "start"}
									onSelect={(id) => setStep(id)}
								/>
							</div>
						</DialogHeader>
						<div className="max-h-[min(36rem,calc(100vh-14rem))] overflow-y-auto px-4 pb-4">
							{step === "start" ? (
								<div className="grid gap-3">
									<span className="text-muted-foreground text-[13px] leading-5">
										How do you want to start?
									</span>
									<div
										role="radiogroup"
										aria-label="How to start"
										className="grid grid-cols-3 gap-2"
									>
										{STARTS.map(({ id, label, icon: Icon }) => (
											<button
												key={id}
												type="button"
												role="radio"
												aria-checked={start === id}
												onClick={() => setStart(id)}
												className={cn(
													"hover:bg-state-hover flex h-10.5 items-center gap-2 rounded-lg border px-3 text-[13px] transition-colors",
													start === id && "border-primary bg-card hover:bg-card font-medium",
												)}
											>
												<Icon
													className={cn("size-3.5", id === "describe" && "text-yellow-300")}
													aria-hidden
												/>
												{label}
											</button>
										))}
									</div>
									{start === "describe" ? (
										<div className="grid gap-1.5">
											<FieldLabel htmlFor="new-agent-description">
												What should this agent do?
											</FieldLabel>
											<Textarea
												id="new-agent-description"
												autoFocus
												value={description}
												onChange={(event) => setDescription(event.target.value)}
												className="min-h-24"
												placeholder="An agent that reviews pull requests for accessibility issues. Read-only."
											/>
											<FieldDescription>
												Kilo drafts the agent from this. You'll review every field next.
											</FieldDescription>
										</div>
									) : start === "copy" ? (
										<AgentPicker library={library} selected={source} onSelect={setSource} />
									) : (
										<p className="text-muted-foreground text-sm">
											Fill in every field yourself on the next step.
										</p>
									)}
								</div>
							) : (
								<div className="grid gap-4">
									{drafted ? (
										<div className="flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
											<SparklesIcon className="size-3.5 shrink-0 text-amber-500" aria-hidden />
											<span className="flex-1">
												Kilo drafted this from your description. Check each field before continuing.
											</span>
											<Button
												type="button"
												variant="ghost"
												size="xs"
												disabled={busy}
												onClick={() => void run(draft)}
											>
												Redraft
											</Button>
										</div>
									) : null}
									<AgentForm fields={fields} onChange={setFields} savedAs={name} />
								</div>
							)}
							{error ? <FieldError className="mt-3">{error}</FieldError> : null}
						</div>
						<DialogFooter className="mx-0 mb-0 px-4 py-3">
							{step === "review" ? (
								<Button
									type="button"
									variant="ghost"
									disabled={busy}
									onClick={() => setStep("start")}
									className="mr-auto"
								>
									Back
								</Button>
							) : null}
							<Button type="button" variant="outline" disabled={busy} onClick={onClose}>
								Cancel
							</Button>
							<Button type="submit" disabled={!canContinue || busy}>
								{busy ? <Spinner data-icon="inline-start" aria-hidden /> : null}
								{busy && step === "start" ? "Drafting…" : busy ? "Creating…" : primaryLabel}
							</Button>
						</DialogFooter>
					</form>
				)}
			</DialogContent>
		</Dialog>
	);
}

function AgentPicker({
	library,
	selected,
	onSelect,
}: {
	library: AgentLibrary;
	selected: LibraryAgent | undefined;
	onSelect(agent: LibraryAgent): void;
}) {
	const [query, setQuery] = useState("");
	const needle = query.trim().toLowerCase();
	const groups = [
		{ title: "Mine", agents: library.mine, organization: false },
		{ title: "From Anaconda", agents: library.organization, organization: true },
		{
			title: "Built-in",
			agents: library.builtIn.filter((agent) => !agent.disabled),
			organization: false,
		},
	]
		.map((group) => ({
			...group,
			agents: group.agents.filter((agent) =>
				`${agent.displayName} ${agent.description ?? ""}`.toLowerCase().includes(needle),
			),
		}))
		.filter((group) => group.agents.length > 0);
	return (
		<div className="overflow-hidden rounded-lg border">
			<label className="flex h-9 items-center gap-2 border-b px-3">
				<SearchIcon className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
				<input
					type="search"
					aria-label="Search agents to copy"
					placeholder="Search agents to copy"
					value={query}
					onChange={(event) => setQuery(event.currentTarget.value)}
					className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-[13px] leading-5 outline-none"
				/>
			</label>
			<div role="listbox" aria-label="Agents to copy" className="max-h-72 overflow-y-auto p-1">
				{groups.length === 0 ? (
					<p className="text-muted-foreground px-2 py-2 text-[13px]">No agents match.</p>
				) : (
					groups.map((group) => (
						<div key={group.title}>
							<div className="text-muted-foreground flex h-7 items-center px-2 text-xs font-medium">
								{group.title}
							</div>
							{group.agents.map((agent) => {
								const appearance = agentAppearance(agent.name, agent.color);
								// As on the Agents page: the organization's agents carry its shield.
								const Icon = group.organization ? ShieldIcon : appearance.icon;
								const isSelected = selected?.name === agent.name;
								return (
									<button
										key={agent.name}
										type="button"
										role="option"
										aria-selected={isSelected}
										onClick={() => onSelect(agent)}
										className={cn(
											"hover:bg-state-hover flex min-h-11 w-full items-center gap-2.5 rounded-md px-2 py-1 text-left",
											isSelected && "bg-state-hover",
										)}
									>
										<Icon
											className="size-3.5 shrink-0"
											style={appearance.color ? { color: appearance.color } : undefined}
											aria-hidden
										/>
										<span className="flex min-w-0 flex-1 flex-col">
											<span className="truncate text-[13px] leading-4.5">{agent.displayName}</span>
											{agent.description ? (
												<span className="text-muted-foreground truncate text-xs leading-4">
													{agent.description}
												</span>
											) : null}
										</span>
										{isSelected ? (
											<CheckIcon className="size-3.5 shrink-0" strokeWidth={2.5} aria-hidden />
										) : null}
									</button>
								);
							})}
						</div>
					))
				)}
			</div>
		</div>
	);
}
