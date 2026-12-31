import { ArrowUpRightIcon } from "lucide-react";
import { useState } from "react";

import { KernelOs } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";

import type { Source } from "../contracts";
import { sourceNames } from "./Sources";

const ids = { slack: "thread", jira: "issue", github: "github" };

/** Opens the original Slack thread, Jira issue or GitHub item. */
export function SourceLink({
	url,
	source,
	detail,
}: {
	readonly url: string;
	readonly source: Source;
	readonly detail?: string;
}) {
	const os = useDomainObject(KernelOs);
	const [failed, setFailed] = useState(false);
	const open = async () => {
		setFailed(false);
		const opened = await os?.methods.openExternal({ url }).catch(() => false);
		if (!opened) setFailed(true);
	};
	const action = `Open in ${sourceNames[source]}`;
	return (
		<>
			<Button
				variant="ghost"
				size="xs"
				className={
					detail ? "hover:text-info hover:bg-foreground/8 tabular-nums" : "text-info -ml-2"
				}
				aria-label={detail ? `${action}: ${detail}` : undefined}
				title={detail ? action : undefined}
				data-qa-id={`activity-open-${ids[source]}`}
				disabled={!os}
				onClick={() => void open()}
			>
				{detail ?? action}
				<ArrowUpRightIcon
					data-icon="inline-end"
					aria-hidden
					className={detail && "text-muted-foreground"}
				/>
			</Button>
			{failed && (
				<p role="alert" className="text-destructive text-xs">
					Could not open the link. Try again.
				</p>
			)}
		</>
	);
}
