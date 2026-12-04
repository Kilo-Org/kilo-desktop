import { useEffect, useState } from "react";

import { KernelOs } from "@kilo-desktop/kernel";
import {
	RenderContribution,
	useContextKey,
	useDomainObject,
	useExtensions,
} from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	FieldContent,
	FieldDescription,
	FieldLegend,
	FieldSet,
} from "@kilo-desktop/ui/components/field";
import { SkeletonText } from "@kilo-desktop/ui/components/skeleton";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { SUMMARY_CARD_SURFACE, SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { revealInFileManagerLabel } from "@kilo-desktop/ui/lib/reveal-in-file-manager";

import { SupportRow } from "../../../contracts";

type Os = NonNullable<ReturnType<typeof useDomainObject<typeof KernelOs>>>;

/**
 * Settings → About "Support" card: the application log row (desktop only)
 * plus rows other plugins contribute to `kilo.shell/support-row`. Each row
 * sits in its own wrapper because `SummaryCard.Row` sets `border-0`, which
 * would otherwise cancel the card's `divide-y` separators.
 */
export function AboutSupportSection() {
	const os = useDomainObject(KernelOs);
	const desktop = useContextKey("kernel/desktop");
	const rows = useExtensions(SupportRow);
	const logsOs = desktop ? os : null;
	if (!logsOs && rows.length === 0) return null;

	return (
		<FieldSet
			className="min-w-0 gap-2.5"
			aria-labelledby="about-support-heading"
			data-qa-id="about-support"
		>
			<FieldContent className="px-4">
				<FieldLegend id="about-support-heading" variant="label" className="mb-0">
					Support
				</FieldLegend>
				<FieldDescription className="text-xs">
					Information to include when you contact support.
				</FieldDescription>
			</FieldContent>
			<section className={SUMMARY_CARD_SURFACE}>
				{logsOs ? (
					<div data-qa-id="about-logs">
						<ApplicationLogsRow os={logsOs} />
					</div>
				) : null}
				{rows.map((row) => (
					<div key={row.key}>
						<RenderContribution contribution={row} />
					</div>
				))}
			</section>
		</FieldSet>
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
