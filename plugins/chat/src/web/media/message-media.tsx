import type { SessionMessageAssistantTool, SessionMessageInfo } from "@kilocode/client";

import { useIsInTurnWorkFold } from "../tools/turn-work-fold-context";
import { ChatImage } from "./ChatImage";
import { fileName, savedImages, toolImages } from "./message-images";

/**
 * The images a tool call returned, under its row. Inside a settled turn's fold
 * they render nothing: the turn shows them below the fold (the timeline's
 * `HoistedPart`), unless `hoisted` says this is that row.
 */
export function ToolImageAttachments({
	tool,
	hoisted = false,
}: {
	readonly tool: SessionMessageAssistantTool | undefined;
	readonly hoisted?: boolean;
}) {
	const folded = useIsInTurnWorkFold();
	const attachments = toolImages(tool);
	if ((folded && !hoisted) || attachments.length === 0) return null;
	return (
		<div className="my-2 flex flex-wrap gap-2" data-qa-id="chat-tool-images">
			{attachments.map((attachment, index) => (
				<ChatImage
					// A tool result's images are fixed once returned and never reorder.
					// react-doctor-disable-next-line react-doctor/no-array-index-as-key
					key={`${String(index)}-${attachment.url.slice(0, 64)}`}
					source={{ url: attachment.url }}
					filename={attachment.filename}
					size="sm"
				/>
			))}
		</div>
	);
}

/**
 * The image files a turn wrote (a plot a script saved, an SVG the agent
 * wrote), read from the workspace and shown at the end of the turn.
 */
export function TurnSavedImages({
	messages,
}: {
	readonly messages: readonly SessionMessageInfo[];
}) {
	const { images, more } = savedImages(messages);
	if (images.length === 0) return null;
	return (
		<div
			role="group"
			aria-label="Images saved in this turn"
			className="mt-3 flex flex-wrap items-end gap-2"
			data-qa-id="chat-saved-images"
		>
			{images.map((image) => (
				<ChatImage
					key={image.path}
					source={{ path: image.path, revision: image.revision }}
					alt={fileName(image.path)}
					size="sm"
					hideWhenUnavailable
				/>
			))}
			{more > 0 ? <span className="text-muted-foreground pb-1 text-xs">+{more} more</span> : null}
		</div>
	);
}
