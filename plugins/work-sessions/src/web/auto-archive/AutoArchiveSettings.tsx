import { useState, type FormEvent } from "react";

import type { Contribution } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState, useExtensions } from "@kilo-desktop/kernel/web";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { Input } from "@kilo-desktop/ui/components/input";
import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { Switch } from "@kilo-desktop/ui/components/switch";

import {
	AutoArchive,
	AutoArchiveRule,
	INACTIVE_AUTO_ARCHIVE_RULE,
	isAutoArchiveRuleEnabled,
	MAX_INACTIVE_DAYS,
	MIN_INACTIVE_DAYS,
	type AutoArchiveState,
} from "../../contracts/model";

type Rule = Contribution<typeof AutoArchiveRule>;
type Update = (patch: {
	readonly rules?: Record<string, boolean>;
	readonly inactiveDays?: number;
}) => void;

const selectState = (state: AutoArchiveState) => state;

/** One card per top-level rule. */
const CARD = "border-border bg-card min-w-0 overflow-hidden rounded-lg border";
/** The options that refine the rule above them, as in the Account page's details panel. */
const OPTIONS = "border-border bg-background/60 border-t py-1";

const hasDays = (rule: Rule) => rule.key === INACTIVE_AUTO_ARCHIVE_RULE;

const qaId = (key: string) => `auto-archive-rule-${key.replace("/", "-")}`;

/**
 * Settings → Sessions: a card per top-level configurable `auto-archive-rule`;
 * while it is on, its child rules (and the inactivity rule's days) are rows
 * in a panel under it.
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
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="auto-archive-settings">
			<SettingsPageHeader />
			{topLevel.map((rule) => {
				const enabled = state ? isAutoArchiveRuleEnabled(rules, rule.key, state) : false;
				const children = toggles.filter((child) => child.metadata.parent === rule.key);
				return (
					<section key={rule.key} className={CARD}>
						<RuleToggle
							rule={rule}
							checked={enabled}
							disabled={!state}
							onChange={(checked) => update({ rules: { [rule.key]: checked } })}
						/>
						{enabled && state && (hasDays(rule) || children.length > 0) ? (
							<div className={OPTIONS} data-qa-id={`${qaId(rule.key)}-options`}>
								{hasDays(rule) ? (
									<InactiveDays
										key={state.inactiveDays}
										days={state.inactiveDays}
										onSave={(inactiveDays) => update({ inactiveDays })}
									/>
								) : null}
								{children.map((child) => (
									<RuleToggle
										key={child.key}
										rule={child}
										checked={state.rules[child.key] ?? child.metadata.defaultEnabled}
										disabled={false}
										onChange={(checked) => update({ rules: { [child.key]: checked } })}
									/>
								))}
							</div>
						) : null}
					</section>
				);
			})}
			{error ? <FieldError className="text-sm">{error}</FieldError> : null}
		</div>
	);
}

function RuleToggle({
	rule,
	checked,
	disabled,
	onChange,
}: {
	readonly rule: Rule;
	readonly checked: boolean;
	readonly disabled: boolean;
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
						disabled={disabled}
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
	days,
	onSave,
}: {
	readonly days: number;
	readonly onSave: (days: number) => void;
}) {
	const [value, setValue] = useState(String(days));
	const parsed = Number(value);
	const valid =
		value.trim() !== "" &&
		Number.isInteger(parsed) &&
		parsed >= MIN_INACTIVE_DAYS &&
		parsed <= MAX_INACTIVE_DAYS;

	const save = () => {
		if (valid && parsed !== days) onSave(parsed);
	};
	const submit = (event: FormEvent) => {
		event.preventDefault();
		save();
	};

	return (
		<div>
			<SummaryCard.Row>
				<SummaryCard.Content>
					<SummaryCard.Title>
						<label htmlFor="auto-archive-inactive-days">Archive after</label>
					</SummaryCard.Title>
					<SummaryCard.Description>
						Days since anyone last worked in the session.
					</SummaryCard.Description>
				</SummaryCard.Content>
				<SummaryCard.Actions>
					<form onSubmit={submit} className="flex items-center gap-2">
						<Input
							id="auto-archive-inactive-days"
							type="number"
							inputMode="numeric"
							min={MIN_INACTIVE_DAYS}
							max={MAX_INACTIVE_DAYS}
							value={value}
							aria-invalid={!valid}
							onChange={(event) => setValue(event.target.value)}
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
