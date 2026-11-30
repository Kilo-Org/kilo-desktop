import { ChevronDownIcon, CircleAlertIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Alert, AlertDescription, AlertTitle } from "@kilo-desktop/ui/components/alert";
import { Badge } from "@kilo-desktop/ui/components/badge";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@kilo-desktop/ui/components/collapsible";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { MarkdownContent } from "@kilo-desktop/ui/components/markdown-content";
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
} from "../contracts";
import { CardList, DetailBlock } from "./settings-parts";
import { TemplateIcon } from "./template-icons";
import { useLoaded } from "./use-loaded";

type TemplateIssue = { source: string; message: string };
type TemplatesHandle = DomainObjectHandle<typeof WorkbookTemplates>;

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
 * Settings → Workbooks' Templates: the workbook templates on offer, one card
 * each, folded to its name and description; expanding a card reads the whole
 * template and shows what a workbook made from it holds (its agent guide,
 * what the wizard asks for, then its pages and their sections). Read-only for
 * now. Templates skipped as invalid are listed above the cards with why.
 */
export function TemplateCards() {
	const templates = useDomainObjectState(WorkbookTemplates, selectTemplates) ?? [];
	const issues = useDomainObjectState(WorkbookTemplates, selectIssues) ?? [];
	const [openId, setOpenId] = useState<string | null>(null);

	return (
		<>
			{issues.length > 0 ? <SkippedTemplates issues={issues} /> : null}
			{templates.length > 0 ? (
				<CardList>
					{templates.map((template) => (
						<TemplateCard
							key={template.id}
							template={template}
							open={openId === template.id}
							onOpenChange={(open) => setOpenId(open ? template.id : null)}
						/>
					))}
				</CardList>
			) : (
				<p className="text-muted-foreground text-sm" data-qa-id="workbooks-settings-empty">
					No templates yet. They appear here once a plugin offers one or you save your own.
				</p>
			)}
		</>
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

const readTemplate = (templates: TemplatesHandle, summary: TemplateSummary) =>
	templates.methods.get({ id: summary.id });

function TemplateDetails({ summary }: { readonly summary: TemplateSummary }) {
	// Read again whenever the templates change, since the summary is new then.
	const loaded = useLoaded(useDomainObject(WorkbookTemplates) ?? undefined, summary, readTemplate);
	const sectionTypes = useDomainObjectState(SectionTypes, selectSectionTypes) ?? [];

	if (!loaded) {
		return (
			<p className="text-muted-foreground flex items-center gap-2 text-sm">
				<Spinner aria-hidden="true" /> Reading the template…
			</p>
		);
	}
	if ("error" in loaded) return <FieldError>{loaded.error}</FieldError>;
	const template = loaded.value;

	const lookup = (type: string) => sectionTypes.find((candidate) => candidate.id === type);
	const pages = resolveSections(template, lookup);
	return (
		<div className="flex min-w-0 flex-col gap-5">
			<AgentGuide guide={template.guide} />
			{summary.fields.length > 0 ? (
				<DetailBlock title="Asks for">
					<ul
						className="bg-card grid min-w-0 grid-cols-[12rem_auto] justify-start gap-x-4 gap-y-1.5 rounded-md border px-3.5 py-2.5 text-sm"
						data-qa-id="workbooks-settings-questions"
					>
						{summary.fields.map((field) => (
							<li key={field.id} className="col-span-2 grid grid-cols-subgrid items-baseline">
								<span className="truncate">{field.label}</span>
								<span className="text-muted-foreground text-xs">
									{field.required ? "required" : "optional"}
								</span>
							</li>
						))}
					</ul>
				</DetailBlock>
			) : null}
			<DetailBlock title="Pages">
				<PagesList pages={pages} />
			</DetailBlock>
		</div>
	);
}

type ResolvedPage = ReturnType<typeof resolveSections>[number];

/** Section, type and what it holds: the same columns on every page, so they line up. */
const SECTION_COLUMNS =
	"grid min-w-0 items-baseline gap-x-4 gap-y-0.5 @xl:grid-cols-[12rem_6.5rem_minmax(0,1fr)]";

/**
 * The template's pages in order, each a header row (its title) over its
 * sections, one row each in three columns: the
 * section's title, its type, and what it holds (two lines, in full on hover).
 * A page of one section still lists it: a page holds sections.
 */
function PagesList({ pages }: { readonly pages: readonly ResolvedPage[] }) {
	return (
		<div className="bg-card divide-border min-w-0 divide-y overflow-hidden rounded-md border text-sm">
			{pages.map((resolved) => (
				<PageGroup key={resolved.page.title} resolved={resolved} />
			))}
		</div>
	);
}

function PageGroup({ resolved: { page, sections } }: { readonly resolved: ResolvedPage }) {
	return (
		<div className="min-w-0" data-qa-id={`workbooks-settings-page-${qaSlug(page.title)}`}>
			<p className="bg-muted/40 flex min-w-0 items-center gap-1.5 border-b px-3.5 py-2 font-medium">
				<span className="truncate">{page.title}</span>
			</p>
			<ul className="flex min-w-0 flex-col gap-1.5 px-3.5 py-2.5">
				{sections.map((section) => (
					<li key={section.id}>
						<SectionRow
							name={<span className="truncate">{section.title}</span>}
							type={section.type}
							holds={section.collects}
						/>
					</li>
				))}
			</ul>
		</div>
	);
}

function SectionRow({
	name,
	type,
	holds,
}: {
	readonly name: ReactNode;
	readonly type: string;
	readonly holds: string | undefined;
}) {
	return (
		<div className={SECTION_COLUMNS}>
			{name}
			<span className="text-muted-foreground truncate font-mono text-[11px]">{type}</span>
			<Holds text={holds} />
		</div>
	);
}

function Holds({ text }: { readonly text: string | undefined }) {
	return text ? (
		<span className="text-muted-foreground line-clamp-2 min-w-0 break-words" title={text}>
			{text}
		</span>
	) : null;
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
