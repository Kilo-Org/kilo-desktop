import type { FC } from "react";

import { useChatThread, useComposerDraft } from "../runtime/chat-thread-context";
import { AttachmentTile } from "../thread/attachment";
import { useFileObjectUrl } from "../thread/file-object-url";
import { useLightboxItem, type LightboxItemInput } from "../thread/lightbox/chat-lightbox";
import type { ComposerAttachment as Attachment } from "./composer-draft";

const STATUS = { reading: "uploading", ready: "done", error: "error" } as const;

/** One unsent attachment: an image opens on its own in the viewer, not the transcript's gallery. */
const ComposerAttachment: FC<{ attachment: Attachment; onRemove: () => void }> = ({
	attachment,
	onRemove,
}) => {
	const { name, kind, file } = attachment;
	const image = kind === "image";
	const src = useFileObjectUrl(image ? file : undefined) ?? (image ? attachment.url : undefined);
	const input: LightboxItemInput | null = src
		? { kind: "image", src, ...(file ? { file } : {}), alt: name, filename: name }
		: null;
	const { ref, open, lightbox, available } = useLightboxItem(input, { gallery: false });

	return (
		<AttachmentTile
			name={name}
			kind={kind}
			src={src}
			status={STATUS[attachment.status]}
			errorMessage={
				attachment.status === "error" ? (attachment.error ?? "Upload failed") : undefined
			}
			triggerRef={ref}
			onOpen={open}
			openable={available}
			viewer={lightbox}
			onRemove={onRemove}
			className="animate-in fade-in-0 zoom-in-95 duration-200 motion-reduce:animate-none"
		/>
	);
};

/** The files the composer will send. */
export const ComposerAttachments: FC = () => {
	const { composer } = useChatThread();
	const { attachments } = useComposerDraft();
	return (
		<div
			data-slot="composer-attachments"
			className="flex w-full flex-row items-center gap-2 overflow-x-auto empty:hidden"
		>
			{attachments.map((attachment) => (
				<ComposerAttachment
					key={attachment.id}
					attachment={attachment}
					onRemove={() => composer.removeAttachment(attachment.id)}
				/>
			))}
		</div>
	);
};
