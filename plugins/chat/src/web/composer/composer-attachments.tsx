import { ComposerPrimitive, useAui, useAuiState } from "@assistant-ui/react";
import type { FC } from "react";

import { AttachmentTile, type AttachmentKind } from "../thread/attachment";
import { useFileObjectUrl } from "../thread/file-object-url";
import { useLightboxItem, type LightboxItemInput } from "../thread/lightbox/chat-lightbox";

const kindOf = (type: string): AttachmentKind =>
	type === "image" || type === "document" ? type : "file";

/** One unsent attachment: an image opens on its own in the viewer, not the transcript's gallery. */
const ComposerAttachment: FC = () => {
	const aui = useAui();
	const kind = useAuiState((s) => kindOf(s.attachment.type));
	const name = useAuiState((s) => s.attachment.name);
	const file = useAuiState((s) =>
		s.attachment.type === "image" ? (s.attachment.file ?? undefined) : undefined,
	);
	const contentSrc = useAuiState((s) =>
		s.attachment.type === "image" && !s.attachment.file
			? s.attachment.content?.find((part) => part.type === "image")?.image
			: undefined,
	);
	const src = useFileObjectUrl(file) ?? contentSrc;
	const status = useAuiState((s) =>
		s.attachment.status.type === "running"
			? "uploading"
			: s.attachment.status.type === "incomplete" && s.attachment.status.reason === "error"
				? "error"
				: "done",
	);
	const errorMessage = useAuiState((s) =>
		s.attachment.status.type === "incomplete" && s.attachment.status.reason === "error"
			? (s.attachment.status.message ?? "Upload failed")
			: undefined,
	);
	const input: LightboxItemInput | null = src
		? {
				kind: "image",
				src,
				...(file ? { file } : {}),
				...(name ? { alt: name, filename: name } : {}),
			}
		: null;
	const { ref, open, lightbox, available } = useLightboxItem(input, { gallery: false });

	return (
		<AttachmentTile
			name={name}
			kind={kind}
			src={src}
			status={status}
			errorMessage={errorMessage}
			triggerRef={ref}
			onOpen={open}
			openable={available}
			viewer={lightbox}
			onRemove={() => aui.attachment.remove()}
			className="animate-in fade-in-0 zoom-in-95 duration-200 motion-reduce:animate-none"
		/>
	);
};

/** The composer's attachments, from its own attachment state (assistant-ui until Phase 4). */
export const ComposerAttachments: FC = () => {
	return (
		<div className="aui-composer-attachments flex w-full flex-row items-center gap-2 overflow-x-auto empty:hidden">
			<ComposerPrimitive.Attachments>{() => <ComposerAttachment />}</ComposerPrimitive.Attachments>
		</div>
	);
};
