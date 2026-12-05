import {
	useRef,
	useState,
	type FocusEvent,
	type FormEvent,
	type KeyboardEvent,
	type MouseEvent,
} from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { Input } from "@kilo-desktop/ui/components/input";
import { SettingsTarget } from "@kilo-desktop/ui/components/settings-page-header";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { Switch } from "@kilo-desktop/ui/components/switch";

import {
	DEFAULT_WORKTREE_CLEANUP_STATE,
	MAX_WORKTREE_CLEANUP_DAYS,
	MIN_ARCHIVED_WORKTREE_DAYS,
	MIN_INACTIVE_WORKTREE_DAYS,
	WorktreeCleanup,
	type WorktreeCleanupState,
} from "../../contracts";

const selectState = (state: WorktreeCleanupState): WorktreeCleanupState => state;

/** Grouped card matching the other settings pages, with a nested reveal panel under active rules. */
const CARD = "bg-card min-w-0 overflow-hidden rounded-lg border";
const OPTIONS = "border-border bg-background/60 border-t py-1";

type Update = (patch: Partial<WorktreeCleanupState>) => void;

function parseDays(value: string, min: number, max: number): number | null {
	const trimmed = value.trim();
	if (!/^\d+$/.test(trimmed)) return null;
	const parsed = Number(trimmed);
	if (!Number.isInteger(parsed) || parsed < min || parsed > max) return null;
	return parsed;
}

function RuleRow({
	id,
	setting,
	title,
	description,
	checked,
	disabled,
	onSwitchMouseDown,
	onChange,
}: {
	readonly id: string;
	readonly setting: string;
	readonly title: string;
	readonly description: string;
	readonly checked: boolean;
	readonly disabled: boolean;
	readonly onSwitchMouseDown?: ((event: MouseEvent<HTMLElement>) => void) | undefined;
	readonly onChange: (checked: boolean) => void;
}) {
	return (
		<SettingsTarget setting={setting}>
			<SummaryCard.Row>
				<SummaryCard.Content>
					<SummaryCard.Title>
						<label htmlFor={id}>{title}</label>
					</SummaryCard.Title>
					<SummaryCard.Description>{description}</SummaryCard.Description>
				</SummaryCard.Content>
				<SummaryCard.Actions>
					<Switch
						id={id}
						checked={checked}
						disabled={disabled}
						onMouseDown={onSwitchMouseDown}
						onCheckedChange={onChange}
						aria-label={title}
						data-qa-id={id}
					/>
				</SummaryCard.Actions>
			</SummaryCard.Row>
		</SettingsTarget>
	);
}

/** Day threshold row, saved when the edit finishes (blur or Enter). */
function DaysRow({
	days,
	min,
	max,
	label,
	description,
	qaId,
	draftValue,
	autoFocus,
	onDraftChange,
	onSubmitDraft,
	onSave,
}: {
	readonly days: number;
	readonly min: number;
	readonly max: number;
	readonly label: string;
	readonly description: string;
	readonly qaId: string;
	readonly draftValue?: string | undefined;
	readonly autoFocus?: boolean | undefined;
	readonly onDraftChange?: ((value: string) => void) | undefined;
	readonly onSubmitDraft?: (() => void) | undefined;
	readonly onSave: (days: number) => void;
}) {
	const [localValue, setLocalValue] = useState(String(days));
	const isDraft = draftValue !== undefined;
	const value = isDraft ? draftValue : localValue;
	const parsed = parseDays(value, min, max);
	const valid = parsed !== null;

	const save = () => {
		if (isDraft) return;
		if (parsed !== null && parsed !== days) onSave(parsed);
	};
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (isDraft) {
			onSubmitDraft?.();
		} else {
			save();
		}
	};

	return (
		<div>
			<SummaryCard.Row>
				<SummaryCard.Content>
					<SummaryCard.Title>
						<label htmlFor={qaId}>{label}</label>
					</SummaryCard.Title>
					<SummaryCard.Description>{description}</SummaryCard.Description>
				</SummaryCard.Content>
				<SummaryCard.Actions>
					<form onSubmit={submit} className="flex items-center gap-2">
						<Input
							id={qaId}
							type="number"
							inputMode="numeric"
							min={min}
							max={max}
							step={1}
							autoFocus={autoFocus}
							value={value}
							onChange={(event) => {
								if (isDraft) onDraftChange?.(event.target.value);
								else setLocalValue(event.target.value);
							}}
							onBlur={save}
							aria-invalid={!valid}
							data-qa-id={qaId}
							className="h-7 w-20 text-sm"
						/>
						<span className="text-muted-foreground text-sm">days</span>
					</form>
				</SummaryCard.Actions>
			</SummaryCard.Row>
			{valid ? null : (
				<FieldError className="px-3 pb-3 text-sm">
					Enter a whole number of days from {min} to {max}.
				</FieldError>
			)}
		</div>
	);
}

/**
 * Retention rule with a day threshold: enabling opens an uncommitted draft and
 * focuses the days input so historical worktrees are not swept at the default
 * 7-day threshold before the person finishes setting their desired age.
 */
function RetentionRuleRow({
	id,
	setting,
	title,
	description,
	optionsQaId,
	daysQaId,
	daysDescription,
	min,
	max,
	enabled,
	days,
	disabled,
	onCommitEnable,
	onDisable,
	onSaveDays,
}: {
	readonly id: string;
	readonly setting: string;
	readonly title: string;
	readonly description: string;
	readonly optionsQaId: string;
	readonly daysQaId: string;
	readonly daysDescription: string;
	readonly min: number;
	readonly max: number;
	readonly enabled: boolean;
	readonly days: number;
	readonly disabled: boolean;
	readonly onCommitEnable: (days: number) => void;
	readonly onDisable: () => void;
	readonly onSaveDays: (days: number) => void;
}) {
	const rowRef = useRef<HTMLDivElement>(null);
	const [draft, setDraft] = useState<string | null>(null);
	const activeDraft = enabled ? null : draft;
	const checked = enabled || activeDraft !== null;

	const commitDraft = (draftText: string) => {
		const parsed = parseDays(draftText, min, max);
		if (parsed === null) return;
		setDraft(null);
		onCommitEnable(parsed);
	};

	const handleToggle = (nextChecked: boolean) => {
		if (!nextChecked) {
			if (activeDraft !== null) {
				setDraft(null);
				return;
			}
			onDisable();
			return;
		}
		if (!enabled) {
			setDraft(String(days));
		}
	};

	const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
		if (activeDraft === null) return;
		const nextTarget = event.relatedTarget;
		if (nextTarget instanceof Node && rowRef.current?.contains(nextTarget)) return;
		commitDraft(activeDraft);
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.key === "Escape" && activeDraft !== null) {
			event.preventDefault();
			event.stopPropagation();
			setDraft(null);
		}
	};

	return (
		<div ref={rowRef} onBlur={handleBlur} onKeyDown={handleKeyDown}>
			<RuleRow
				id={id}
				setting={setting}
				title={title}
				description={description}
				checked={checked}
				disabled={disabled}
				// Prevent clicking the switch off while in draft from blurring and committing first.
				onSwitchMouseDown={activeDraft !== null ? (event) => event.preventDefault() : undefined}
				onChange={handleToggle}
			/>
			{checked ? (
				<div className={OPTIONS} data-qa-id={optionsQaId}>
					<DaysRow
						key={activeDraft !== null ? "draft" : days}
						days={days}
						min={min}
						max={max}
						label="Delete after"
						description={daysDescription}
						qaId={daysQaId}
						draftValue={activeDraft ?? undefined}
						autoFocus={activeDraft !== null}
						onDraftChange={setDraft}
						onSubmitDraft={() => {
							if (activeDraft !== null) commitDraft(activeDraft);
						}}
						onSave={onSaveDays}
					/>
				</div>
			) : null}
		</div>
	);
}

/**
 * Settings → Cleanup → Worktrees: toggles for deleting merged, inactive, and
 * archived sessions' managed worktrees, with configurable day thresholds.
 */
export function WorktreeCleanupSettings() {
	const worktreeCleanup = useDomainObject(WorktreeCleanup);
	const state = useDomainObjectState(WorktreeCleanup, selectState);
	const current = state ?? DEFAULT_WORKTREE_CLEANUP_STATE;
	const disabled = !state;
	const [error, setError] = useState<string | null>(null);

	const update: Update = (patch) => {
		setError(null);
		void worktreeCleanup?.methods.update(patch).catch((caught: unknown) => {
			setError(caught instanceof Error ? caught.message : String(caught));
		});
	};

	return (
		<div className="flex min-w-0 flex-col gap-3" data-qa-id="worktree-cleanup-settings">
			<div className={CARD}>
				<div className="divide-border divide-y">
					<div>
						<RuleRow
							id="worktree-cleanup-delete-merged"
							setting="kilo.git/worktree-delete-merged"
							title="Delete merged worktrees"
							description="Clean up a worktree once its pull request has merged into the default branch."
							checked={current.deleteMerged}
							disabled={disabled}
							onChange={(deleteMerged) => update({ deleteMerged })}
						/>
					</div>

					<div>
						<RuleRow
							id="worktree-cleanup-delete-on-session-delete"
							setting="kilo.git/worktree-delete-on-session-delete"
							title="Delete worktrees for deleted sessions"
							description="Clean up a worktree as soon as its session is deleted."
							checked={current.deleteOnSessionDelete}
							disabled={disabled}
							onChange={(deleteOnSessionDelete) => update({ deleteOnSessionDelete })}
						/>
					</div>

					<RetentionRuleRow
						id="worktree-cleanup-delete-archived"
						setting="kilo.git/worktree-delete-archived"
						title="Delete worktrees for archived sessions"
						description="Clean up worktrees after their sessions are archived."
						optionsQaId="worktree-cleanup-delete-archived-options"
						daysQaId="worktree-cleanup-archived-days"
						daysDescription="Days after archiving. Set to 0 to delete immediately."
						min={MIN_ARCHIVED_WORKTREE_DAYS}
						max={MAX_WORKTREE_CLEANUP_DAYS}
						enabled={current.deleteArchived}
						days={current.archivedDays}
						disabled={disabled}
						onCommitEnable={(archivedDays) => update({ deleteArchived: true, archivedDays })}
						onDisable={() => update({ deleteArchived: false })}
						onSaveDays={(archivedDays) => update({ archivedDays })}
					/>

					<RetentionRuleRow
						id="worktree-cleanup-delete-inactive"
						setting="kilo.git/worktree-delete-inactive"
						title="Delete inactive worktrees"
						description="Clean up worktrees from inactive sessions."
						optionsQaId="worktree-cleanup-delete-inactive-options"
						daysQaId="worktree-cleanup-inactive-days"
						daysDescription="Days without activity."
						min={MIN_INACTIVE_WORKTREE_DAYS}
						max={MAX_WORKTREE_CLEANUP_DAYS}
						enabled={current.deleteInactive}
						days={current.inactiveDays}
						disabled={disabled}
						onCommitEnable={(inactiveDays) => update({ deleteInactive: true, inactiveDays })}
						onDisable={() => update({ deleteInactive: false })}
						onSaveDays={(inactiveDays) => update({ inactiveDays })}
					/>
				</div>
			</div>

			{error ? <FieldError className="text-sm">{error}</FieldError> : null}
		</div>
	);
}
