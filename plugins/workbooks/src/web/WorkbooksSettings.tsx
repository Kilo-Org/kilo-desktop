import { ChevronDownIcon, CircleAlertIcon, HouseIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Alert, AlertDescription, AlertTitle } from "@kilo-desktop/ui/components/alert";
import { Badge } from "@kilo-desktop/ui/components/badge";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@kilo-desktop/ui/components/collapsible";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "@kilo-desktop/ui/components/empty";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { MarkdownContent } from "@kilo-desktop/ui/components/markdown-content";
import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";

import {
	resolveSections,
	SectionTypes,
	USER_TEMPLATE_SOURCE_PREFIX,
	WORKBOOKS_PLUGIN_ID,
	WorkbookTemplates,
	type SectionTypeSummary,
	type TemplateSummary,
	type WorkbookTemplate,
} from "../contracts";
import { TemplateIcon } from "./template-icons";

type TemplateIssue = { source: string; message: string };

const selectTemplates = (state: { templates: TemplateSummary[] }) => state.templates;
const selectIssues = (state: { issues: TemplateIssue[] }) => state.issues;
const selectSectionTypes = (state: { types: SectionTypeSummary[] }) => state.types;

/** Where a template comes from, for its card: kilo.workbooks, the person, or the contributing plugin. */
export function templateOrigin(source: string): string {
	if (source.startsWith(`${WORKBOOKS_PLUGIN_ID}/`)) return "Built in";
	if (source.startsWith(USER_TEMPLATE_SOURCE_PREFIX)) return "Yours";
	const slash = source.indexOf("/");
	return slash > 0 ? source.slice(0, slash) : source;
}

const qaSlug = (text: string) =>
	text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");

/**
 * Settings → Workbooks: the workbook templates on offer, one card each,
 * folded to its name and description; expanding a card reads the whole
 * template and shows what a workbook made from it holds (its Brief questions,
 * pages and sections) and its agent guide. Read-only for now. Templates
 * skipped as invalid are listed above the cards with why.
 */
export function WorkbooksSettings() {
	const templates = useDomainObjectState(WorkbookTemplates, selectTemplates) ?? [];
	const issues = useDomainObjectState(WorkbookTemplates, selectIssues) ?? [];
	const [openId, setOpenId] = useState<string | null>(null);

	return (
		<div className="@container flex min-w-0 flex-col gap-6" data-qa-id="workbooks-settings">
			<SettingsPageHeader />
			{issues.length > 0 ? <SkippedTemplates issues={issues} /> : null}
			{templates.length > 0 ? (
				<div className="bg-card min-w-0 overflow-hidden rounded-lg border">
					<div className="divide-border divide-y">
						{templates.map((template) => (
							<TemplateCard
								key={template.id}
								template={template}
								open={openId === template.id}
								onOpenChange={(open) => setOpenId(open ? template.id : null)}
							/>
						))}
					</div>
				</div>
			) : (
				<Empty className="border" data-qa-id="workbooks-settings-empty">
					<EmptyHeader>
						<EmptyTitle>No workbook templates</EmptyTitle>
						<EmptyDescription>
							Templates appear here once a plugin offers one or you save your own.
						</EmptyDescription>
					</EmptyHeader>
				</Empty>
			)}
		</div>
	);
}

function SkippedTemplates({ issues }: { readonly issues: readonly TemplateIssue[] }) {
	return (
		<Alert variant="destructive" data-qa-id="workbooks-settings-issues">
			<CircleAlertIcon aria-hidden="true" />
			<AlertTitle>
				{issues.length === 1
					? "A template couldn't be used"
					: `${issues.length} templates couldn't be used`}
			</AlertTitle>
			<AlertDescription>
				<ul className="flex flex-col gap-1">
					{issues.map((issue) => (
						<li key={`${issue.source}:${issue.message}`} className="break-words">
							<span className="font-mono text-xs">{issue.source}</span>: {issue.message}
						</li>
					))}
				</ul>
			</AlertDescription>
		</Alert>
	);
}

function TemplateCard({
	template,
	open,
	onOpenChange,
}: {
	readonly template: TemplateSummary;
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
}) {
	const toggleLabel = `Toggle ${template.name} details`;
	return (
		<Collapsible
			open={open}
			onOpenChange={onOpenChange}
			className="min-w-0"
			data-qa-id={`workbooks-settings-template-${template.id}`}
		>
			<SummaryCard.Row>
				<SummaryCard.Trigger type="button" aria-label={toggleLabel}>
					<SummaryCard.Icon>
						<TemplateIcon icon={template.icon} />
					</SummaryCard.Icon>
					<SummaryCard.Content>
						<SummaryCard.Title>{template.name}</SummaryCard.Title>
						<SummaryCard.Description title={template.description}>
							{template.description}
						</SummaryCard.Description>
					</SummaryCard.Content>
				</SummaryCard.Trigger>
				<SummaryCard.Actions className="gap-1.5">
					<Badge variant="secondary" className="pointer-events-none!">
						{templateOrigin(template.source)}
					</Badge>
					<SummaryCard.Toggle
						label={toggleLabel}
						open={open}
						data-qa-id={`workbooks-settings-template-toggle-${template.id}`}
					/>
				</SummaryCard.Actions>
			</SummaryCard.Row>
			<CollapsibleContent>
				<div
					className="border-border bg-background/60 border-t p-4"
					data-qa-id={`workbooks-settings-template-details-${template.id}`}
				>
					<TemplateDetails summary={template} />
				</div>
			</CollapsibleContent>
		</Collapsible>
	);
}

type Loaded = { template: WorkbookTemplate } | { error: string };

/** The whole template, read when its card opens and again whenever the templates change. */
function useWholeTemplate(summary: TemplateSummary): Loaded | null {
	const templates = useDomainObject(WorkbookTemplates);
	const [loaded, setLoaded] = useState<{ for: TemplateSummary; value: Loaded } | null>(null);
	useEffect(() => {
		if (!templates) return;
		let current = true;
		templates.methods
			.get({ id: summary.id })
			.then(
				(template): Loaded => ({ template }),
				(error: unknown): Loaded => ({
					error: error instanceof Error ? error.message : String(error),
				}),
			)
			.then((value) => {
				if (current) setLoaded({ for: summary, value });
			});
		return () => {
			current = false;
		};
	}, [templates, summary]);
	return loaded?.for === summary ? loaded.value : null;
}

function TemplateDetails({ summary }: { readonly summary: TemplateSummary }) {
	const loaded = useWholeTemplate(summary);
	const sectionTypes = useDomainObjectState(SectionTypes, selectSectionTypes) ?? [];

	if (!loaded) {
		return (
			<p className="text-muted-foreground flex items-center gap-2 text-sm">
				<Spinner aria-hidden="true" /> Reading the template…
			</p>
		);
	}
	if ("error" in loaded) return <FieldError>{loaded.error}</FieldError>;

	const lookup = (type: string) => sectionTypes.find((candidate) => candidate.id === type);
	const pages = resolveSections(loaded.template, lookup);
	return (
		<div className="flex min-w-0 flex-col gap-5">
			{summary.fields.length > 0 ? (
				<DetailBlock title="When you create one, it asks for">
					<ul className="flex flex-col gap-1.5" data-qa-id="workbooks-settings-questions">
						{summary.fields.map((field) => (
							<li key={field.id} className="text-sm">
								<span className="font-medium">{field.label}</span>
								<span className="text-muted-foreground">
									{field.required ? " · required" : " · optional"}
								</span>
								{field.hint ? (
									<span className="text-muted-foreground block text-xs">{field.hint}</span>
								) : null}
							</li>
						))}
					</ul>
				</DetailBlock>
			) : null}
			<DetailBlock title="Pages and sections">
				<div className="grid gap-3 @xl:grid-cols-2">
					{pages.map(({ page, sections }) => (
						<div
							key={page.title}
							className="bg-card min-w-0 rounded-md border p-3"
							data-qa-id={`workbooks-settings-page-${qaSlug(page.title)}`}
						>
							<p className="flex items-center gap-1.5 text-sm font-medium">
								{page.home ? (
									<HouseIcon className="text-muted-foreground size-3.5" aria-label="Home page" />
								) : null}
								{page.title}
							</p>
							<ul className="mt-2 flex flex-col gap-2">
								{sections.map((section) => (
									<li key={section.id} className="min-w-0 text-sm">
										<span className="flex min-w-0 items-center gap-1.5">
											<span className="truncate">{section.title}</span>
											<Badge variant="outline" className="shrink-0 font-mono text-[10px]">
												{section.type}
											</Badge>
										</span>
										{section.collects ? (
											<span className="text-muted-foreground block text-xs break-words">
												{section.collects}
											</span>
										) : null}
									</li>
								))}
							</ul>
						</div>
					))}
				</div>
			</DetailBlock>
			<AgentGuide guide={loaded.template.guide} />
		</div>
	);
}

function DetailBlock({
	title,
	children,
}: {
	readonly title: string;
	readonly children: ReactNode;
}) {
	return (
		<section className="flex min-w-0 flex-col gap-2">
			<h3 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">{title}</h3>
			{children}
		</section>
	);
}

/** The template's agent guide, folded: it is long, and for agents more than people. */
function AgentGuide({ guide }: { readonly guide: string }) {
	return (
		<Collapsible>
			<div className="border-border overflow-hidden rounded-md border">
				<CollapsibleTrigger
					type="button"
					className="group hover:bg-muted flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors"
					data-qa-id="workbooks-settings-guide-toggle"
				>
					<span className="min-w-0">
						<span className="block text-sm font-medium">Agent guide</span>
						<span className="text-muted-foreground block text-xs">
							How agents are told to work in workbooks made from this template.
						</span>
					</span>
					<ChevronDownIcon className="text-muted-foreground size-4 shrink-0 transition-transform group-aria-expanded:rotate-180" />
				</CollapsibleTrigger>
				<CollapsibleContent>
					<MarkdownContent
						text={guide}
						className="bg-card max-h-96 overflow-y-auto border-t p-3"
						data-qa-id="workbooks-settings-guide"
					/>
				</CollapsibleContent>
			</div>
		</Collapsible>
	);
}
