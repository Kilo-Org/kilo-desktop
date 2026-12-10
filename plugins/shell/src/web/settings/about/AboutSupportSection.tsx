import { useEffect, useState } from "react";
import { ExternalLinkIcon } from "lucide-react";

import { KernelOs } from "@kilo-desktop/kernel";
import {
	RenderContribution,
	useContextKey,
	useDomainObject,
	useExtensions,
} from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
import { SettingsSection } from "@kilo-desktop/ui/components/settings-page-header";
import { SkeletonText } from "@kilo-desktop/ui/components/skeleton";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { SUMMARY_CARD_SURFACE, SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { revealInFileManagerLabel } from "@kilo-desktop/ui/lib/reveal-in-file-manager";

import { SupportRow } from "../../../contracts";
import { DOCUMENTATION_URL } from "../../documentation";

type Os = NonNullable<ReturnType<typeof useDomainObject<typeof KernelOs>>>;

/**
 * Settings → About "Support" card: the documentation and application log
 * rows (desktop only), then rows other plugins contribute to
 * `kilo.shell/support-row`. Each row sits in its own wrapper because `SummaryCard.Row` sets `border-0`, which
 * would otherwise cancel the card's `divide-y` separators.
 */
export function AboutSupportSection() {
	const os = useDomainObject(KernelOs);
	const desktop = useContextKey("kernel/desktop");
	const rows = useExtensions(SupportRow);
	const desktopOs = desktop ? os : null;
	if (!desktopOs && rows.length === 0) return null;

	return (
		<SettingsSection title="Support" headingId="about-support-heading" data-qa-id="about-support">
			<section className={SUMMARY_CARD_SURFACE}>
				{desktopOs ? (
					<>
						<div data-qa-id="about-documentation">
							<DocumentationRow os={desktopOs} />
						</div>
						<div data-qa-id="about-logs">
							<ApplicationLogsRow os={desktopOs} />
						</div>
					</>
				) : null}
				{rows.map((row) => (
					<div key={row.key}>
						<RenderContribution contribution={row} />
					</div>
				))}
			</section>
		</SettingsSection>
	);
}

function DocumentationRow({ os }: { readonly os: Os }) {
	return (
		<SummaryCard.Row>
			<SummaryCard.Content>
				<SummaryCard.Title>Documentation</SummaryCard.Title>
				<SummaryCard.Description>Guides and reference for Kilo Desktop.</SummaryCard.Description>
			</SummaryCard.Content>
			<SummaryCard.Actions>
				<Button
					variant="secondary"
					data-qa-id="about-open-documentation"
					onClick={() =>
						void os.methods.openExternal({ url: DOCUMENTATION_URL }).catch(() => undefined)
					}
				>
					Open documentation
					<ExternalLinkIcon data-icon="inline-end" aria-hidden="true" />
				</Button>
			</SummaryCard.Actions>
		</SummaryCard.Row>
	);
}

const REVEAL_LOG_FAILED_MESSAGE = "Could not show the application log file";

function ApplicationLogsRow({ os }: { readonly os: Os }) {
	const logFilePath = useLogFilePath(os);

	const showLogFile = async () => {
		try {
			const { revealed } = await os.methods.showLogs(undefined);
			if (!revealed) toast.error(REVEAL_LOG_FAILED_MESSAGE);
		} catch (error) {
			toast.error(REVEAL_LOG_FAILED_MESSAGE, {
				description: error instanceof Error ? error.message : "An unexpected error occurred.",
			});
		}
	};

	return (
		<SummaryCard.Row>
			<SummaryCard.Content>
				<SummaryCard.Title>Application logs</SummaryCard.Title>
				{logFilePath === null ? null : (
					<SummaryCard.Description>
						{logFilePath === undefined ? (
							<SkeletonText className="w-56" />
						) : (
							<code className="text-xs break-all">{logFilePath}</code>
						)}
					</SummaryCard.Description>
				)}
			</SummaryCard.Content>
			<SummaryCard.Actions>
				<Button
					variant="secondary"
					data-qa-id="about-show-log-file"
					onClick={() => void showLogFile()}
				>
					{revealInFileManagerLabel()}
				</Button>
			</SummaryCard.Actions>
		</SummaryCard.Row>
	);
}

/**
 * `undefined` while loading; `null` when the read fails — the path is
 * display-only, so a failure just leaves it out.
 */
function useLogFilePath(os: Os): string | null | undefined {
	const [path, setPath] = useState<string | null | undefined>(undefined);

	useEffect(() => {
		let active = true;
		os.methods
			.logFilePath(undefined)
			.then((result) => {
				if (active) setPath(result);
			})
			.catch(() => {
				if (active) setPath(null);
			});
		return () => {
			active = false;
		};
	}, [os]);

	return path;
}
