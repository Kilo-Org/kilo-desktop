import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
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
import { Button } from "@kilo-desktop/ui/components/button";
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
	type WorktreeCleanupPatch,
	type WorktreeCleanupState,
} from "../../contracts";

const selectState = (state: WorktreeCleanupState): WorktreeCleanupState => state;

/** Grouped card matching the other settings pages, with a nested reveal panel under active rules. */
const CARD = "bg-card min-w-0 overflow-hidden rounded-lg border";
const OPTIONS = "border-border bg-background/60 border-t py-1";

type Update = (patch: WorktreeCleanupPatch) => void;

interface PendingDeleteConfirm {
	readonly title: string;
	readonly patch: WorktreeCleanupPatch;
	readonly matchCount: number | null;
	readonly onConfirmed?: () => void;
}

function parseDays(value: string, min: number, max: number): number | null {
	const trimmed = value.trim();
	if (!/^\d+$/.test(trimmed)) return null;
	const parsed = Number(trimmed);
	if (!Number.isInteger(parsed) || parsed < min || parsed > max) return null;
	return parsed;
}

function worktreeCountLabel(count: number): string {
	return count === 1 ? "1 existing worktree" : `${count} existing worktrees`;
}

function RuleRow({
	id,
	setting,
	title,
	description,
	checked,
	disabled,
	onChange,
}: {
	readonly id: string;
	readonly setting: string;
	readonly title: string;
	readonly description: string;
	readonly checked: boolean;
	readonly disabled: boolean;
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
						onCheckedChange={onChange}
						aria-label={title}
						data-qa-id={id}
					/>
				</SummaryCard.Actions>
			</SummaryCard.Row>
		</SettingsTarget>
	);
}

/** Day threshold row, saved on Enter/blur once active, or via Save while in draft. */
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
 * Retention rule with a day threshold: enabling opens an uncommitted draft with
 * explicit Save/Cancel controls so clicking away never deletes worktrees at the
 * default 7-day threshold; saving confirms with the live match count.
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
	onRequestEnable,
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
	readonly onRequestEnable: (days: number, onConfirmed: () => void) => void;
	readonly onDisable: () => void;
	readonly onSaveDays: (days: number) => void;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	const activeDraft = enabled ? null : draft;
	const checked = enabled || activeDraft !== null;
	const draftParsed = activeDraft !== null ? parseDays(activeDraft, min, max) : null;

	const submitDraft = (draftText: string) => {
		const parsed = parseDays(draftText, min, max);
		if (parsed === null) return;
		onRequestEnable(parsed, () => setDraft(null));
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

	const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.key === "Escape" && activeDraft !== null) {
			event.preventDefault();
			event.stopPropagation();
			setDraft(null);
		}
	};

	return (
		<div onKeyDown={handleKeyDown}>
			<RuleRow
				id={id}
				setting={setting}
				title={title}
				description={description}
				checked={checked}
				disabled={disabled}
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
							if (activeDraft !== null) submitDraft(activeDraft);
						}}
						onSave={onSaveDays}
					/>
					{activeDraft !== null ? (
						<div className="flex items-center justify-end gap-2 px-3 pt-1 pb-2">
							<Button
								type="button"
								variant="ghost"
								size="sm"
								data-qa-id={`${id}-cancel`}
								onClick={() => setDraft(null)}
							>
								Cancel
							</Button>
							<Button
								type="button"
								variant="destructive"
								size="sm"
								disabled={draftParsed === null}
								data-qa-id={`${id}-save`}
								onClick={() => submitDraft(activeDraft)}
							>
								Save
							</Button>
						</div>
					) : null}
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
	const [confirming, setConfirming] = useState<PendingDeleteConfirm | null>(null);
	const confirmRequestId = useRef(0);

	const update: Update = (patch) => {
		setError(null);
		void worktreeCleanup?.methods.update(patch).catch((caught: unknown) => {
			setError(caught instanceof Error ? caught.message : String(caught));
		});
	};

	const requestDeleteConfirm = (request: {
		readonly title: string;
		readonly patch: WorktreeCleanupPatch;
		readonly onConfirmed?: () => void;
	}) => {
		if (!worktreeCleanup) return;
		setError(null);
		const id = ++confirmRequestId.current;
		setConfirming({ ...request, matchCount: null });
		void worktreeCleanup.methods
			.preview(request.patch)
			.then((preview) => {
				if (confirmRequestId.current !== id) return;
				setConfirming((latest) =>
					latest ? { ...latest, matchCount: preview.matchCount } : latest,
				);
			})
			.catch((caught: unknown) => {
				if (confirmRequestId.current !== id) return;
				setConfirming(null);
				setError(caught instanceof Error ? caught.message : String(caught));
			});
	};

	const closeConfirm = () => {
		confirmRequestId.current += 1;
		setConfirming(null);
	};

	const acceptConfirm = () => {
		if (!confirming) return;
		const { patch, onConfirmed } = confirming;
		closeConfirm();
		onConfirmed?.();
		update(patch);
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
							onChange={(deleteMerged) => {
								if (deleteMerged) {
									requestDeleteConfirm({
										title: "Delete merged worktrees",
										patch: { deleteMerged: true },
									});
								} else {
									update({ deleteMerged: false });
								}
							}}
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
						onRequestEnable={(archivedDays, onConfirmed) =>
							requestDeleteConfirm({
								title: "Delete worktrees for archived sessions",
								patch: { deleteArchived: true, archivedDays },
								onConfirmed,
							})
						}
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
						onRequestEnable={(inactiveDays, onConfirmed) =>
							requestDeleteConfirm({
								title: "Delete inactive worktrees",
								patch: { deleteInactive: true, inactiveDays },
								onConfirmed,
							})
						}
						onDisable={() => update({ deleteInactive: false })}
						onSaveDays={(inactiveDays) => update({ inactiveDays })}
					/>
				</div>
			</div>

			{error ? <FieldError className="text-sm">{error}</FieldError> : null}

			<AlertDialog open={confirming !== null} onOpenChange={(open) => !open && closeConfirm()}>
				<AlertDialogContent data-qa-id="worktree-cleanup-delete-confirm">
					<AlertDialogHeader>
						<AlertDialogTitle>Enable automatic worktree deletion?</AlertDialogTitle>
						<AlertDialogDescription>
							{confirming === null || confirming.matchCount === null
								? "Checking how many existing worktrees match…"
								: confirming.matchCount > 0
									? `${worktreeCountLabel(confirming.matchCount)} currently match "${confirming.title}" and will be removed if clean (uncommitted changes and git branches are kept). Future matching worktrees will also be removed automatically.`
									: `No existing worktrees currently match "${confirming.title}". Future matching worktrees will be removed automatically if clean (uncommitted changes and git branches are kept).`}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel data-qa-id="worktree-cleanup-delete-cancel">
							Cancel
						</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							disabled={confirming?.matchCount === null}
							data-qa-id="worktree-cleanup-delete-accept"
							onClick={acceptConfirm}
						>
							Enable deletion
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
