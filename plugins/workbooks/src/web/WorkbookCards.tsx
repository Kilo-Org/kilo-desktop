import { ExternalLinkIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { KernelOs } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { WorkbookTemplates, Workbooks, type TemplateSummary, type Workbook } from "../contracts";
import { NewWorkbookDialog } from "./NewWorkbookDialog";
import { CardList, SettingsGroup, shortDate } from "./settings-parts";
import { TemplateIcon } from "./template-icons";

const selectWorkbooks = (state: { workbooks: Workbook[] }) => state.workbooks;
const selectRefreshing = (state: { refreshing: boolean }) => state.refreshing;
const selectRefreshError = (state: { refreshError: string | null }) => state.refreshError;
const selectTemplates = (state: { templates: TemplateSummary[] }) => state.templates;

const byLastUse = (a: Workbook, b: Workbook) => b.lastUsedAt.localeCompare(a.lastUsedAt);

/**
 * Settings → Workbooks' Your workbooks: every workbook Pages has, most
 * recently used first, refreshed from Pages when the page shows and on
 * Refresh (a failure keeps the last list and says why). Each row names its
 * template and last use, and opens the workbook in Pages. New workbook opens
 * the New Session page's wizard; a workbook made here belongs to no
 * workspace until a session starts on it. Nothing here changes an existing
 * workbook: Pages owns its name and whether it exists.
 */
export function WorkbookCards() {
	const workbooks = useDomainObject(Workbooks) ?? undefined;
	const all = useDomainObjectState(Workbooks, selectWorkbooks) ?? [];
	const refreshing = useDomainObjectState(Workbooks, selectRefreshing) ?? false;
	const refreshError = useDomainObjectState(Workbooks, selectRefreshError) ?? null;
	const templates = useDomainObjectState(WorkbookTemplates, selectTemplates) ?? [];
	useEffect(() => {
		void workbooks?.methods.refresh(undefined);
	}, [workbooks]);
	const wizard = useNewWorkbook();

	const sorted = all.toSorted(byLastUse);
	return (
		<SettingsGroup
			title="Your workbooks"
			qaId="workbooks-settings-your-workbooks"
			action={
				<div className="flex items-center gap-1">
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						aria-label="Refresh from Pages"
						title="Refresh from Pages"
						disabled={!workbooks || refreshing}
						data-qa-id="workbooks-settings-refresh"
						onClick={() => void workbooks?.methods.refresh(undefined)}
					>
						<RefreshCwIcon className={cn(refreshing && "animate-spin")} aria-hidden="true" />
					</Button>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={!workbooks || templates.length === 0}
						data-qa-id="workbooks-settings-new"
						onClick={wizard.open}
					>
						<PlusIcon data-icon="inline-start" aria-hidden="true" />
						New workbook
					</Button>
				</div>
			}
		>
			{refreshError ? (
				<FieldError data-qa-id="workbooks-settings-refresh-error">
					Couldn't read your workbooks from Pages: {refreshError}
				</FieldError>
			) : null}
			{sorted.length > 0 ? (
				<CardList qaId="workbooks-settings-workbooks">
					{sorted.map((workbook) => (
						<WorkbookRow
							key={workbook.id}
							workbook={workbook}
							template={templates.find((candidate) => candidate.id === workbook.templateId)}
						/>
					))}
				</CardList>
			) : (
				<p className="text-muted-foreground text-sm" data-qa-id="workbooks-settings-no-workbooks">
					{refreshing
						? "Looking for your workbooks in Pages…"
						: "No workbooks yet. Create one with New workbook."}
				</p>
			)}
			{wizard.isOpen ? (
				<NewWorkbookDialog
					templates={templates}
					busy={wizard.busy}
					error={wizard.error}
					onClose={wizard.close}
					onCreate={wizard.create}
				/>
			) : null}
		</SettingsGroup>
	);
}

/** The New workbook wizard's state: open, creating, and why the last try failed. */
function useNewWorkbook() {
	const workbooks = useDomainObject(Workbooks);
	const [isOpen, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const create = async (templateId: string, name: string, values: Record<string, string>) => {
		if (!workbooks) return;
		setBusy(true);
		setError(null);
		try {
			await workbooks.methods.create({ workspaceId: null, templateId, name, values });
			setOpen(false);
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure));
		}
		setBusy(false);
	};
	return {
		isOpen,
		busy,
		error,
		open: () => {
			setError(null);
			setOpen(true);
		},
		close: () => setOpen(false),
		create: (templateId: string, name: string, values: Record<string, string>) =>
			void create(templateId, name, values),
	};
}

/** One workbook: a row that opens it in Pages. */
function WorkbookRow({
	workbook,
	template,
}: {
	readonly workbook: Workbook;
	readonly template: TemplateSummary | undefined;
}) {
	const os = useDomainObject(KernelOs);
	const templateName = template?.name ?? workbook.templateName ?? workbook.templateId;
	const openInPages =
		workbook.url && os ? () => void os.methods.openExternal({ url: workbook.url! }) : undefined;
	return (
		<SummaryCard.Row
			data-qa-id={`workbooks-settings-workbook-${workbook.id}`}
			data-workbook-id={workbook.id}
		>
			<SummaryCard.Button
				aria-label={`Open ${workbook.name} in Pages`}
				title={openInPages ? "Open in Pages" : undefined}
				disabled={!openInPages}
				className="disabled:cursor-default"
				data-qa-id={`workbooks-settings-workbook-open-${workbook.id}`}
				onClick={openInPages}
			>
				<SummaryCard.Icon>
					<TemplateIcon icon={template?.icon} />
				</SummaryCard.Icon>
				<SummaryCard.Content>
					<SummaryCard.Title>
						<span className="truncate">{workbook.name}</span>
					</SummaryCard.Title>
					<SummaryCard.Description>
						{templateName} · Last used {shortDate(workbook.lastUsedAt)}
					</SummaryCard.Description>
				</SummaryCard.Content>
			</SummaryCard.Button>
			{openInPages ? (
				<SummaryCard.Actions>
					<ExternalLinkIcon className="text-muted-foreground size-4" aria-hidden="true" />
				</SummaryCard.Actions>
			) : null}
		</SummaryCard.Row>
	);
}
