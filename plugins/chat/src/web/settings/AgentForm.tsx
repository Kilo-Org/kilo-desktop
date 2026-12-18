import { BotIcon } from "lucide-react";

import { ColorSwatchPicker } from "@kilo-desktop/ui/components/color-swatch-picker";
import { Field, FieldDescription, FieldLabel } from "@kilo-desktop/ui/components/field";
import { Input } from "@kilo-desktop/ui/components/input";
import { Popover, PopoverContent, PopoverTrigger } from "@kilo-desktop/ui/components/popover";
import { Switch } from "@kilo-desktop/ui/components/switch";
import { Textarea } from "@kilo-desktop/ui/components/textarea";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { SettingsModelPicker } from "../selection/SettingsModelPicker";
import { ACCESS_LABELS, type AgentAccess } from "./agent-access";
import type { AgentDraft } from "./useAgentLibrary";

const COLORS = [
	{ value: "#F97316", label: "Orange", color: "#F97316" },
	{ value: "#EAB308", label: "Yellow", color: "#EAB308" },
	{ value: "#22C55E", label: "Green", color: "#22C55E" },
	{ value: "#06B6D4", label: "Cyan", color: "#06B6D4" },
	{ value: "#3B82F6", label: "Blue", color: "#3B82F6" },
	{ value: "#A855F7", label: "Purple", color: "#A855F7" },
	{ value: "#EC4899", label: "Pink", color: "#EC4899" },
] as const;

/** What the agent form edits. */
export interface AgentFields {
	readonly title: string;
	readonly description: string;
	readonly prompt: string;
	readonly mode: AgentDraft["mode"];
	readonly model: string | null;
	readonly color: string | null;
	readonly access: AgentAccess;
	/** Edit some paths, as typed: one glob per line or comma-separated. */
	readonly pathsText: string;
}

/**
 * The agent's fields, as in the New agent review step and Edit: name and
 * "when to use it" beside its colour, then whether other agents may call it,
 * its model, what it can change, and its instructions.
 */
export function AgentForm({
	fields,
	onChange,
	nameLocked = false,
	savedAs,
}: {
	fields: AgentFields;
	onChange(fields: AgentFields): void;
	/** Editing can't rename: the name is the agent's file. */
	nameLocked?: boolean;
	/** The file name it will be saved as. */
	savedAs: string;
}) {
	const set = <K extends keyof AgentFields>(key: K, value: AgentFields[K]) =>
		onChange({ ...fields, [key]: value });
	const callable = fields.mode !== "primary";

	return (
		<div className="grid gap-4">
			<div className="flex gap-3">
				<div className="flex shrink-0 flex-col items-center gap-1 pt-6">
					<Popover>
						<PopoverTrigger
							aria-label="Agent color"
							className="hover:bg-state-hover flex size-12 items-center justify-center rounded-lg border transition-colors"
							style={fields.color ? { color: fields.color } : undefined}
						>
							<BotIcon className="size-5" aria-hidden />
						</PopoverTrigger>
						<PopoverContent align="start" className="w-auto p-3">
							<ColorSwatchPicker
								aria-label="Color"
								swatches={COLORS}
								value={fields.color}
								onValueChange={(color) => set("color", color)}
							/>
						</PopoverContent>
					</Popover>
					<span className="text-muted-foreground text-xs">
						{fields.color ? "Change" : "Choose"}
					</span>
				</div>
				<div className="grid min-w-0 flex-1 gap-3">
					<Field>
						<FieldLabel htmlFor="agent-form-title">Name</FieldLabel>
						<Input
							id="agent-form-title"
							value={fields.title}
							disabled={nameLocked}
							onChange={(event) => set("title", event.target.value)}
							placeholder="e.g. Release helper"
						/>
						<FieldDescription>
							Saved as <code className="font-mono">{savedAs}</code>
						</FieldDescription>
					</Field>
					<Field>
						<FieldLabel htmlFor="agent-form-description">When to use it</FieldLabel>
						<Input
							id="agent-form-description"
							value={fields.description}
							onChange={(event) => set("description", event.target.value)}
							placeholder="e.g. Prepares release notes and version bumps"
						/>
						<FieldDescription>
							Orchestrator reads this to decide when to hand work to this agent.
						</FieldDescription>
					</Field>
				</div>
			</div>

			<div className="bg-card divide-border divide-y overflow-hidden rounded-lg border">
				<div className="flex items-center gap-4 p-3">
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="text-sm font-medium">Let other agents call it</span>
						<span className="text-muted-foreground text-xs">
							Orchestrator and other agents can hand work to it.
						</span>
					</div>
					<Switch
						aria-label="Let other agents call it"
						checked={callable}
						onCheckedChange={(on) => set("mode", on ? "all" : "primary")}
					/>
				</div>
				<div className="flex items-center gap-4 p-3">
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="text-sm font-medium">Model</span>
						<span className="text-muted-foreground text-xs">
							Left unset, it uses your default model.
						</span>
					</div>
					<div className="w-60 shrink-0">
						<SettingsModelPicker
							aria-label="Model"
							value={fields.model}
							onChange={(model) => set("model", model)}
						/>
					</div>
				</div>
				<div className="flex flex-col gap-3 p-3">
					<div className="flex items-center gap-4">
						<div className="flex min-w-0 flex-1 flex-col gap-0.5">
							<span className="text-sm font-medium">What it can do</span>
							<span className="text-muted-foreground text-xs">
								Files it can edit and whether it can run commands without asking.
							</span>
						</div>
						<div
							role="radiogroup"
							aria-label="What it can do"
							className="flex h-8 shrink-0 rounded-lg bg-white/5 p-0.75"
						>
							{(Object.keys(ACCESS_LABELS) as AgentAccess[]).map((access) => (
								<button
									key={access}
									type="button"
									role="radio"
									aria-checked={fields.access === access}
									onClick={() => set("access", access)}
									className={cn(
										"flex items-center rounded-[7px] px-2.5 text-xs transition-colors",
										fields.access === access
											? "bg-muted text-foreground font-medium"
											: "text-muted-foreground hover:text-foreground",
									)}
								>
									{ACCESS_LABELS[access]}
								</button>
							))}
						</div>
					</div>
					{fields.access === "some-paths" ? (
						<Field>
							<FieldLabel htmlFor="agent-form-paths">Paths it can edit</FieldLabel>
							<Textarea
								id="agent-form-paths"
								value={fields.pathsText}
								onChange={(event) => set("pathsText", event.target.value)}
								className="min-h-16 font-mono text-xs"
								placeholder={"plans/**\ndocs/*.md"}
							/>
							<FieldDescription>One per line. It asks before running commands.</FieldDescription>
						</Field>
					) : null}
				</div>
			</div>

			<Field>
				<FieldLabel htmlFor="agent-form-prompt">Instructions</FieldLabel>
				<Textarea
					id="agent-form-prompt"
					value={fields.prompt}
					onChange={(event) => set("prompt", event.target.value)}
					className="min-h-24 font-mono text-xs"
					placeholder="Tell the agent what it does, how it works and what it must not do."
				/>
			</Field>
		</div>
	);
}
