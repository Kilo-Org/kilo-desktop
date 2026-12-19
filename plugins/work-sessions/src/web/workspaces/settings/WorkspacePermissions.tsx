import { EllipsisIcon, PlusIcon, XIcon } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { Input } from "@kilo-desktop/ui/components/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@kilo-desktop/ui/components/select";
import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { PermissionDecision, PermissionRuleEntry, Workspace } from "../../../contracts";
import { useWorkspacePermissions } from "./useWorkspacePermissions";
import { GlobalDefaultsLink } from "./settings-scope";

type Action = PermissionRuleEntry["action"];

const ACTION_STYLE: Record<Action, { label: string; className: string }> = {
	allow: { label: "Allow", className: "text-success" },
	deny: { label: "Deny", className: "text-destructive" },
	ask: { label: "Ask", className: "text-foreground" },
};

const DECISION_STYLE: Record<PermissionDecision["decision"], { label: string; className: string }> =
	{
		"allowed-once": { label: "Allowed once", className: "text-success" },
		"always-allowed": { label: "Always allowed", className: "text-success" },
		blocked: { label: "Blocked", className: "text-destructive" },
	};

/** Global Defaults rules shown before "Show all", so the decision log stays in view. */
const COLLAPSED_APP_RULES = 5;

const COLUMNS = "grid grid-cols-[6.5rem_minmax(0,1fr)_6rem_8.5rem_1.75rem] items-center gap-3";

/** The current time, refreshed every `intervalMs` so relative times stay current. */
function useNow(intervalMs: number): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), intervalMs);
		return () => clearInterval(timer);
	}, [intervalMs]);
	return now;
}

function timeAgo(at: number, now: number): string {
	const minutes = Math.round((now - at) / 60_000);
	if (minutes < 1) return "Just now";
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	return `${Math.round(hours / 24)}d ago`;
}

/**
 * Workspace settings → Permissions: the rules agents follow (this
 * workspace's kilo.json first, then the global one) and the log of every
 * approval and block made in the workspace's chats.
 */
export function WorkspacePermissions({ workspace }: { workspace: Workspace }) {
	const permissions = useWorkspacePermissions({ kind: "workspace", workspace });
	const [adding, setAdding] = useState(false);
	const [showAllGlobal, setShowAllGlobal] = useState(false);
	const globalRules = permissions.rules?.global ?? [];
	const shownGlobal = showAllGlobal ? globalRules : globalRules.slice(0, COLLAPSED_APP_RULES);

	return (
		<div className="flex min-w-0 flex-col gap-6">
			<SettingsPageHeader
				title="Permissions"
				description="What agents may do without asking in this workspace."
			/>
			<section className="flex flex-col gap-4" data-qa-id="workspace-permission-rules">
				<div className="flex items-end gap-4">
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<h2 className="text-sm font-medium">Auto-approve rules</h2>
						<p className="text-muted-foreground flex items-center gap-1 text-sm leading-snug">
							Workspace rules are checked first, then Global Defaults
							<GlobalDefaultsLink page="permissions" label="Open rules in Global Defaults" />
						</p>
					</div>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={adding}
						onClick={() => setAdding(true)}
					>
						<PlusIcon data-icon="inline-start" aria-hidden />
						Add rule
					</Button>
				</div>
				<div className="bg-card overflow-hidden rounded-lg border">
					{adding ? (
						<AddRuleRow
							onCancel={() => setAdding(false)}
							onAdd={async (rule) => {
								if (await permissions.addRule(rule)) setAdding(false);
							}}
						/>
					) : null}
					<table className="w-full">
						<thead>
							<tr
								className={cn(
									COLUMNS,
									"text-muted-foreground border-b px-3 py-2 text-left text-xs font-medium",
								)}
							>
								<th className="font-medium">Tool</th>
								<th className="font-medium">Pattern</th>
								<th className="font-medium">Action</th>
								<th className="text-right font-medium">Source</th>
								<th>
									<span className="sr-only">Remove</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{permissions.rules?.workspace.map((rule) => (
								<RuleRow
									key={`w:${rule.tool}:${rule.pattern}`}
									rule={rule}
									source="workspace"
									onRemove={() => permissions.removeRule(rule.tool, rule.pattern)}
								/>
							))}
							{shownGlobal.map((rule) => (
								<RuleRow key={`g:${rule.tool}:${rule.pattern}`} rule={rule} source="global" />
							))}
						</tbody>
					</table>
					{globalRules.length > COLLAPSED_APP_RULES ? (
						<button
							type="button"
							onClick={() => setShowAllGlobal((shown) => !shown)}
							className="text-muted-foreground hover:bg-state-hover hover:text-foreground w-full px-3 py-2.5 text-left text-xs font-medium transition-colors"
						>
							{showAllGlobal
								? "Show fewer Global Defaults rules"
								: `Show all ${globalRules.length} Global Defaults rules`}
						</button>
					) : null}
					{permissions.rules &&
					permissions.rules.workspace.length + permissions.rules.global.length === 0 &&
					!adding ? (
						<p className="text-muted-foreground px-3 py-3 text-sm">
							No rules yet. Agents ask before running commands or editing files.
						</p>
					) : null}
				</div>
			</section>
			<DecisionLog
				entries={permissions.log}
				onClear={() => void permissions.clearLog()}
				onMakeRule={(rule) => void permissions.addRule(rule)}
			/>
			{permissions.error ? <FieldError>{permissions.error}</FieldError> : null}
		</div>
	);
}

function RuleRow({
	rule,
	source,
	onRemove,
}: {
	rule: PermissionRuleEntry;
	source: "workspace" | "global";
	onRemove?: () => void;
}) {
	const isGlobal = source === "global";
	const action = ACTION_STYLE[rule.action];
	return (
		<tr
			data-qa-id="workspace-permission-rule"
			className={cn(COLUMNS, "border-border h-10 border-b px-3 text-sm last:border-b-0")}
		>
			<td className={cn("truncate font-mono text-xs", isGlobal && "text-muted-foreground")}>
				{rule.tool}
			</td>
			<td
				className={cn("truncate font-mono text-xs", isGlobal && "text-muted-foreground")}
				title={rule.pattern}
			>
				{rule.pattern}
			</td>
			<td className={cn(isGlobal ? "text-muted-foreground" : action.className)}>{action.label}</td>
			<td
				className={cn(
					"flex items-center justify-end gap-1.5 text-xs",
					isGlobal ? "text-muted-foreground" : "text-info",
				)}
			>
				<span
					className={cn(
						"size-1.5 rounded-full",
						isGlobal ? "border-muted-foreground border-[1.5px]" : "bg-info",
					)}
					aria-hidden
				/>
				{isGlobal ? "Global Defaults" : "This workspace"}
			</td>
			<td>
				{onRemove ? (
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label={`Remove ${rule.tool} ${rule.pattern}`}
						onClick={onRemove}
					>
						<XIcon />
					</Button>
				) : null}
			</td>
		</tr>
	);
}

function AddRuleRow({
	onAdd,
	onCancel,
}: {
	onAdd(rule: PermissionRuleEntry): void;
	onCancel(): void;
}) {
	const [tool, setTool] = useState("bash");
	const [pattern, setPattern] = useState("");
	const [action, setAction] = useState<Action>("allow");
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (tool.trim() && pattern.trim())
			onAdd({ tool: tool.trim(), pattern: pattern.trim(), action });
	};
	return (
		<form
			aria-label="New rule"
			onSubmit={submit}
			className={cn(COLUMNS, "bg-muted/30 border-b px-3 py-2")}
		>
			<Input
				aria-label="Tool"
				value={tool}
				onChange={(event) => setTool(event.target.value)}
				className="h-7 font-mono text-xs"
			/>
			<Input
				aria-label="Pattern"
				placeholder="pnpm test*"
				autoFocus
				value={pattern}
				onChange={(event) => setPattern(event.target.value)}
				className="h-7 font-mono text-xs"
			/>
			<Select
				value={action}
				items={(Object.keys(ACTION_STYLE) as Action[]).map((value) => ({
					value,
					label: ACTION_STYLE[value].label,
				}))}
				onValueChange={(next) => next && setAction(next as Action)}
			>
				<SelectTrigger aria-label="Action" className="h-7! w-full py-0! text-xs">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectGroup>
						{(Object.keys(ACTION_STYLE) as Action[]).map((value) => (
							<SelectItem key={value} value={value}>
								{ACTION_STYLE[value].label}
							</SelectItem>
						))}
					</SelectGroup>
				</SelectContent>
			</Select>
			<div className="flex justify-end gap-1">
				<Button type="button" variant="ghost" size="xs" onClick={onCancel}>
					Cancel
				</Button>
				<Button type="submit" size="xs" disabled={!tool.trim() || !pattern.trim()}>
					Add
				</Button>
			</div>
			<span />
		</form>
	);
}

function DecisionLog({
	entries,
	onClear,
	onMakeRule,
}: {
	entries: readonly PermissionDecision[] | null;
	onClear(): void;
	onMakeRule(rule: PermissionRuleEntry): void;
}) {
	const now = useNow(60_000);
	return (
		<section className="flex flex-col gap-4" data-qa-id="workspace-permission-log">
			<div className="flex items-end gap-4">
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<h2 className="text-sm font-medium">Decision log</h2>
					<p className="text-muted-foreground text-sm leading-snug">
						Every approval and block in this workspace's chats. Kept on this computer only.
					</p>
				</div>
				{entries && entries.length > 0 ? (
					<Button type="button" variant="ghost" size="sm" onClick={onClear}>
						Clear log
					</Button>
				) : null}
			</div>
			<div className="bg-card overflow-hidden rounded-lg border">
				{entries === null ? null : entries.length === 0 ? (
					<p className="text-muted-foreground px-3 py-3 text-sm">
						No decisions yet. Approvals and blocks from chats in this workspace show up here.
					</p>
				) : (
					<ul>
						{entries.map((entry) => (
							<DecisionRow key={entry.id} entry={entry} now={now} onMakeRule={onMakeRule} />
						))}
					</ul>
				)}
			</div>
		</section>
	);
}

function DecisionRow({
	entry,
	now,
	onMakeRule,
}: {
	entry: PermissionDecision;
	now: number;
	onMakeRule(rule: PermissionRuleEntry): void;
}) {
	const decision = DECISION_STYLE[entry.decision];
	const what = entry.patterns.join(", ") || "—";
	const tool = entry.tool;
	const pattern = entry.patterns[0];
	return (
		<li
			data-qa-id="workspace-permission-decision"
			className="border-border flex h-11 items-center gap-3 border-b px-3 text-sm last:border-b-0"
		>
			<span className="text-muted-foreground w-16 shrink-0 text-xs">{timeAgo(entry.at, now)}</span>
			<span className="w-20 shrink-0 truncate font-mono text-xs">{tool ?? "—"}</span>
			<span className="min-w-0 flex-1 truncate font-mono text-xs" title={what}>
				{what}
			</span>
			<span className={cn("w-28 shrink-0 text-xs font-medium", decision.className)}>
				{decision.label}
			</span>
			<span className="text-muted-foreground w-24 shrink-0 text-right text-xs">
				{entry.by === "you" ? "You" : "Auto-approved"}
			</span>
			{tool && pattern ? (
				<DropdownMenu>
					<DropdownMenuTrigger
						render={<Button type="button" variant="ghost" size="icon-xs" />}
						aria-label={`Make a rule from ${tool} ${what}`}
					>
						<EllipsisIcon />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-60">
						<DropdownMenuItem onClick={() => onMakeRule({ tool, pattern, action: "allow" })}>
							Always allow in this workspace
						</DropdownMenuItem>
						<DropdownMenuItem onClick={() => onMakeRule({ tool, pattern, action: "deny" })}>
							Always deny in this workspace
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			) : (
				<span className="size-6 shrink-0" />
			)}
		</li>
	);
}
