import type { AttachmentCardDetailsProps } from "@kilo-desktop/plugin-chat/contracts";

import { SourceMark, sourceNames } from "./Sources";
import { taskCardData } from "./task-card";

/** A task's summary and sources on its card in a chat. */
export function TaskCardDetails({ data }: AttachmentCardDetailsProps) {
	const parsed = taskCardData.safeParse(data);
	if (!parsed.success) return null;
	const { summary, sources, more } = parsed.data;
	return (
		<>
			{summary && <span className="text-muted-foreground line-clamp-2 text-xs">{summary}</span>}
			{sources.length > 0 && (
				<span className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
					{sources.map(({ source, label }) => (
						<span
							key={`${source} ${label}`}
							className="inline-flex max-w-full min-w-0 items-center gap-1.5"
						>
							<SourceMark source={source} className="size-3.5" />
							<span className="sr-only">{sourceNames[source]}: </span>
							<span className="truncate">{label}</span>
						</span>
					))}
					{more > 0 && <span>+{more} more</span>}
				</span>
			)}
		</>
	);
}
