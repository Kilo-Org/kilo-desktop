import { useRef, useState, type FocusEvent, type FormEvent, type KeyboardEvent } from "react";

import type { Contribution } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState, useExtensions } from "@kilo-desktop/kernel/web";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { Input } from "@kilo-desktop/ui/components/input";
import { SettingsTarget } from "@kilo-desktop/ui/components/settings-page-header";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@kilo-desktop/ui/components/select";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { Switch } from "@kilo-desktop/ui/components/switch";

import {
	AutoArchive,
	AutoArchiveRule,
	autoArchiveRuleAction,
	INACTIVE_AUTO_ARCHIVE_RULE,
	isAutoArchiveRuleEnabled,
	MAX_INACTIVE_DAYS,
	MIN_INACTIVE_DAYS,
	type AutoArchiveAction,
	type AutoArchiveState,
} from "../../contracts/model";

type Rule = Contribution<typeof AutoArchiveRule>;
type Update = (patch: {
	readonly rules?: Record<string, boolean>;
	readonly actions?: Record<string, AutoArchiveAction>;
	readonly inactiveDays?: number;
}) => void;

const selectState = (state: AutoArchiveState) => state;

/** Grouped card matching the other settings pages, with a nested reveal panel under active rules. */
const CARD = "bg-card min-w-0 overflow-hidden rounded-lg border";
const OPTIONS = "border-border bg-background/60 border-t py-1";

const ACTION_OPTIONS: readonly { readonly value: AutoArchiveAction; readonly label: string }[] = [
	{ value: "off", label: "Off" },
	{ value: "archive", label: "Archive" },
	{ value: "delete", label: "Delete" },
];

const hasDays = (rule: Rule) => rule.key === INACTIVE_AUTO_ARCHIVE_RULE;

const qaId = (key: string) => `auto-archive-rule-${key.replace("/", "-")}`;

function parseInactiveDays(value: string): number | null {
	const trimmed = value.trim();
	if (!/^\d+$/.test(trimmed)) return null;
	const parsed = Number(trimmed);
	if (!Number.isInteger(parsed) || parsed < MIN_INACTIVE_DAYS || parsed > MAX_INACTIVE_DAYS) {
		return null;
	}
	return parsed;
}

/**
 * Settings → Cleanup → Sessions: each top-level configurable `auto-archive-rule`
 * picks `Off`, `Archive`, or `Delete`; while active, its child guard rules (and
 * the inactivity rule's days) sit in a reveal panel underneath it.
 * Rules that always apply have no row.
 */
export function AutoArchiveSettings() {
	const rules = useExtensions(AutoArchiveRule);
	const autoArchive = useDomainObject(AutoArchive);
	const state = useDomainObjectState(AutoArchive, selectState);
	const [error, setError] = useState<string | null>(null);

	const update: Update = (patch) => {
		setError(null);
		void autoArchive?.methods.update(patch).catch((caught: unknown) => {
			setError(caught instanceof Error ? caught.message : String(caught));
		});
	};

	const toggles = rules.filter((rule) => rule.metadata.configurable);
	const topLevel = toggles.filter(
		(rule) => !rule.metadata.parent || !toggles.some(({ key }) => key === rule.metadata.parent),
	);

	return (
		<div className="flex min-w-0 flex-col gap-3" data-qa-id="auto-archive-settings">
			<div className={CARD}>
				<div className="divide-border divide-y">
					{topLevel.map((rule) => (
						<TopLevelRuleRow
							key={rule.key}
							rule={rule}
							rules={rules}
							childrenRules={toggles.filter((child) => child.metadata.parent === rule.key)}
							state={state}
							onUpdate={update}
						/>
					))}
				</div>
			</div>
			{error ? <FieldError className="text-sm">{error}</FieldError> : null}
		</div>
	);
}

interface EnablingDraft {
	readonly action: "archive" | "delete";
	readonly daysText: string;
	readonly childRules: Record<string, boolean>;
}

/**
 * Top-level rule row. When turning on a rule that reveals hidden options (days
 * or child guards), hold the change in a local draft until the user submits
 * (Enter) or leaves the row, so historical sessions aren't swept before they
 * can configure the newly revealed options.
 */
function TopLevelRuleRow({
	rule,
	rules,
	childrenRules,
	state,
	onUpdate,
}: {
	readonly rule: Rule;
	readonly rules: readonly Rule[];
	readonly childrenRules: readonly Rule[];
	readonly state: AutoArchiveState | undefined;
	readonly onUpdate: Update;
}) {
	const rowRef = useRef<HTMLDivElement>(null);
	const selectOpenRef = useRef(false);
	const [draft, setDraft] = useState<EnablingDraft | null>(null);

	const savedAction: AutoArchiveAction = state
		? autoArchiveRuleAction(rules, rule.key, state)
		: "off";
	const activeDraft = savedAction === "off" ? draft : null;
	const action: AutoArchiveAction = activeDraft ? activeDraft.action : savedAction;
	const enabled = action !== "off";
	const revealsOptions = hasDays(rule) || childrenRules.length > 0;

	const commitDraft = (current: EnablingDraft) => {
		const parsedDays = hasDays(rule) ? parseInactiveDays(current.daysText) : null;
		if (hasDays(rule) && parsedDays === null) return;
		setDraft(null);
		onUpdate({
			actions: { [rule.key]: current.action },
			...(Object.keys(current.childRules).length > 0 ? { rules: current.childRules } : {}),
			...(parsedDays !== null ? { inactiveDays: parsedDays } : {}),
		});
	};

	const handleActionChange = (next: AutoArchiveAction) => {
		if (!state) return;
		if (savedAction === "off" && revealsOptions) {
			if (next === "off") {
				setDraft(null);
				return;
			}
			setDraft((current) => ({
				action: next,
				daysText: current?.daysText ?? String(state.inactiveDays),
				childRules: current?.childRules ?? {},
			}));
			return;
		}
		setDraft(null);
		onUpdate({ actions: { [rule.key]: next } });
	};

	const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
		if (!activeDraft || selectOpenRef.current) return;
		const nextTarget = event.relatedTarget;
		if (nextTarget instanceof Node) {
			if (rowRef.current?.contains(nextTarget)) return;
			if (
				nextTarget instanceof Element &&
				nextTarget.closest('[data-slot="select-content"]') !== null
			) {
				return;
			}
		}
		commitDraft(activeDraft);
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.key === "Escape" && activeDraft && !selectOpenRef.current) {
			event.preventDefault();
			event.stopPropagation();
			setDraft(null);
		}
	};

	return (
		<div ref={rowRef} onBlur={handleBlur} onKeyDown={handleKeyDown}>
			<RuleActionSelect
				rule={rule}
				action={action}
				disabled={!state}
				onOpenChange={(open) => {
					selectOpenRef.current = open;
				}}
				onChange={handleActionChange}
			/>
			{enabled && state && revealsOptions ? (
				<div className={OPTIONS} data-qa-id={`${qaId(rule.key)}-options`}>
					{hasDays(rule) ? (
						<InactiveDays
							key={activeDraft ? "draft" : state.inactiveDays}
							action={action}
							days={state.inactiveDays}
							draftValue={activeDraft?.daysText}
							onDraftChange={(daysText) =>
								setDraft((current) => (current ? { ...current, daysText } : current))
							}
							onSubmitDraft={() => {
								if (activeDraft) commitDraft(activeDraft);
							}}
							onSave={(inactiveDays) => onUpdate({ inactiveDays })}
						/>
					) : null}
					{childrenRules.map((child) => {
						const savedChecked = isAutoArchiveRuleEnabled(rules, child.key, state);
						const checked = activeDraft
							? (activeDraft.childRules[child.key] ?? savedChecked)
							: savedChecked;
						return (
							<RuleToggle
								key={child.key}
								rule={child}
								checked={checked}
								onChange={(nextChecked) => {
									if (activeDraft) {
										setDraft((current) =>
											current
												? {
														...current,
														childRules: { ...current.childRules, [child.key]: nextChecked },
													}
												: current,
										);
									} else {
										onUpdate({ rules: { [child.key]: nextChecked } });
									}
								}}
							/>
						);
					})}
				</div>
			) : null}
		</div>
	);
}

function RuleActionSelect({
	rule,
	action,
	disabled,
	onOpenChange,
	onChange,
}: {
	readonly rule: Rule;
	readonly action: AutoArchiveAction;
	readonly disabled: boolean;
	readonly onOpenChange: (open: boolean) => void;
	readonly onChange: (action: AutoArchiveAction) => void;
}) {
	const id = qaId(rule.key);
	return (
		<SettingsTarget setting={rule.key}>
			<SummaryCard.Row>
				<SummaryCard.Content>
					<SummaryCard.Title>
						<label htmlFor={id}>{rule.metadata.title}</label>
					</SummaryCard.Title>
					{rule.metadata.description ? (
						<SummaryCard.Description>{rule.metadata.description}</SummaryCard.Description>
					) : null}
				</SummaryCard.Content>
				<SummaryCard.Actions>
					<Select
						value={action}
						items={ACTION_OPTIONS}
						disabled={disabled}
						onOpenChange={onOpenChange}
						onValueChange={(value) => {
							if (value === "off" || value === "archive" || value === "delete") {
								onChange(value);
							}
						}}
					>
						<SelectTrigger
							id={id}
							aria-label={rule.metadata.title}
							className="h-8! w-28"
							data-qa-id={id}
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								{ACTION_OPTIONS.map((option) => (
									<SelectItem
										key={option.value}
										value={option.value}
										data-qa-id={`${id}-${option.value}`}
									>
										{option.label}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
				</SummaryCard.Actions>
			</SummaryCard.Row>
		</SettingsTarget>
	);
}

function RuleToggle({
	rule,
	checked,
	onChange,
}: {
	readonly rule: Rule;
	readonly checked: boolean;
	readonly onChange: (checked: boolean) => void;
}) {
	const id = qaId(rule.key);
	return (
		<div>
			<SummaryCard.Row>
				<SummaryCard.Content>
					<SummaryCard.Title>
						<label htmlFor={id}>{rule.metadata.title}</label>
					</SummaryCard.Title>
					{rule.metadata.description ? (
						<SummaryCard.Description>{rule.metadata.description}</SummaryCard.Description>
					) : null}
				</SummaryCard.Content>
				<SummaryCard.Actions>
					<Switch
						id={id}
						checked={checked}
						onCheckedChange={onChange}
						aria-label={rule.metadata.title}
						data-qa-id={id}
					/>
				</SummaryCard.Actions>
			</SummaryCard.Row>
		</div>
	);
}

/** The inactivity rule's days, saved when the edit is finished (blur or Enter). */
function InactiveDays({
	action,
	days,
	draftValue,
	onDraftChange,
	onSubmitDraft,
	onSave,
}: {
	readonly action: "archive" | "delete";
	readonly days: number;
	readonly draftValue?: string | undefined;
	readonly onDraftChange: (value: string) => void;
	readonly onSubmitDraft: () => void;
	readonly onSave: (days: number) => void;
}) {
	const [localValue, setLocalValue] = useState(String(days));
	const isDraft = draftValue !== undefined;
	const value = isDraft ? draftValue : localValue;
	const parsed = parseInactiveDays(value);
	const valid = parsed !== null;

	const save = () => {
		if (isDraft) return;
		if (parsed !== null && parsed !== days) onSave(parsed);
	};
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (isDraft) {
			onSubmitDraft();
		} else {
			save();
		}
	};

	const label = action === "delete" ? "Delete after" : "Archive after";

	return (
		<div>
			<SummaryCard.Row>
				<SummaryCard.Content>
					<SummaryCard.Title>
						<label htmlFor="auto-archive-inactive-days">{label}</label>
					</SummaryCard.Title>
					<SummaryCard.Description>Days without activity.</SummaryCard.Description>
				</SummaryCard.Content>
				<SummaryCard.Actions>
					<form onSubmit={submit} className="flex items-center gap-2">
						<Input
							id="auto-archive-inactive-days"
							type="number"
							inputMode="numeric"
							step={1}
							min={MIN_INACTIVE_DAYS}
							max={MAX_INACTIVE_DAYS}
							value={value}
							aria-invalid={!valid}
							onChange={(event) => {
								if (isDraft) onDraftChange(event.target.value);
								else setLocalValue(event.target.value);
							}}
							onBlur={save}
							className="h-7 w-20 text-sm"
							data-qa-id="auto-archive-inactive-days"
						/>
						<span className="text-muted-foreground text-sm">days</span>
					</form>
				</SummaryCard.Actions>
			</SummaryCard.Row>
			{valid ? null : (
				<FieldError className="px-3 pb-3 text-sm">
					Enter a whole number of days from {MIN_INACTIVE_DAYS} to {MAX_INACTIVE_DAYS}.
				</FieldError>
			)}
		</div>
	);
}
