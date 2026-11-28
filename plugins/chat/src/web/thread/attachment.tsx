import {
	resolveFileMediaType,
	resolveImageMediaType,
	toMediaWireUrl,
} from "@assistant-ui/core/internal";
import type { SessionMessageUser } from "@kilocode/client";
import { CircleAlertIcon, FileTextIcon, XIcon } from "lucide-react";
import type { FC, ReactNode, Ref } from "react";

import {
	Attachment,
	AttachmentActions,
	AttachmentContent,
	AttachmentDescription,
	AttachmentMedia,
	AttachmentTitle,
	AttachmentTrigger,
} from "@kilo-desktop/ui/components/attachment";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { PromptMessagePart } from "../runtime/store/types";
import { useLightboxItem } from "./lightbox/chat-lightbox";
import { TooltipIconButton } from "./tooltip-icon-button";

/** A file sent with a user message, by URL (a data URL for inline content). */
export interface MessageFile {
	readonly id: string;
	readonly name: string;
	readonly mime: string;
	readonly url: string;
}

/** A stored user message's files. */
export function userMessageFiles(message: SessionMessageUser): MessageFile[] {
	return (message.files ?? []).map((file, index) => ({
		id: `${message.id}:${index}`,
		name: file.name ?? "file",
		mime: file.mime,
		url:
			file.source.type === "uri"
				? file.source.uri
				: file.data.startsWith("data:")
					? file.data
					: `data:${file.mime};base64,${file.data}`,
	}));
}

/**
 * The files of a prompt still in the outbox, resolved as the outbound prompt
 * resolves them (`toPromptInput`), so the pending and stored copies agree.
 */
export function outboxFiles(clientId: string, parts: readonly PromptMessagePart[]): MessageFile[] {
	const files: MessageFile[] = [];
	for (const part of parts) {
		if (part.type === "image") {
			const mime = resolveImageMediaType(
				part.image,
				(part as { contentType?: string }).contentType,
			);
			files.push({
				id: `${clientId}:${files.length}`,
				name: part.filename ?? "file",
				mime,
				url: toMediaWireUrl(part.image, mime),
			});
		} else if (part.type === "file") {
			const mime = resolveFileMediaType(part.data, part.mimeType);
			files.push({
				id: `${clientId}:${files.length}`,
				name: part.filename ?? "file",
				mime,
				url: part.sourceType === "id" ? part.data : toMediaWireUrl(part.data, mime),
			});
		}
	}
	return files;
}

export type AttachmentKind = "image" | "document" | "file";

const KIND_LABEL: Record<AttachmentKind, string> = {
	image: "Image",
	document: "Document",
	file: "File",
};

export interface AttachmentTileProps {
	readonly name: string;
	readonly kind: AttachmentKind;
	/** The image's preview; files show an icon. */
	readonly src?: string | undefined;
	readonly status?: "done" | "uploading" | "error";
	readonly errorMessage?: string | undefined;
	/** `useLightboxItem`'s element ref: the tile opens the image in the viewer. */
	readonly triggerRef: Ref<HTMLButtonElement>;
	readonly onOpen: () => void;
	/** Whether the tile opens anything (`useLightboxItem`'s `available`). */
	readonly openable: boolean;
	/** `useLightboxItem`'s own viewer, for an image outside the transcript's gallery. */
	readonly viewer: ReactNode;
	/** Unsent (composer) attachments can be removed. */
	readonly onRemove?: (() => void) | undefined;
	readonly className?: string;
}

/** One attachment, sent or in the composer, on the shared `Attachment` surface. */
export const AttachmentTile: FC<AttachmentTileProps> = ({
	name,
	kind,
	src,
	status = "done",
	errorMessage,
	triggerRef,
	onOpen,
	openable,
	viewer,
	onRemove,
	className,
}) => {
	const isImage = kind === "image";
	const isUploading = status === "uploading";
	const isError = status === "error";
	const label = `${KIND_LABEL[kind]} attachment${
		isError ? ", upload failed" : isUploading ? ", uploading" : ""
	}`;

	return (
		<Tooltip>
			<Attachment
				size="xs"
				orientation={isImage ? "vertical" : "horizontal"}
				state={status}
				className={cn(
					"aui-attachment-root",
					isImage ? "w-14 border-0 p-0!" : "h-14 min-w-0",
					className,
				)}
			>
				<AttachmentMedia
					variant={src ? "image" : "icon"}
					className={cn(
						isImage && "size-14 rounded-[calc(var(--composer-radius)-var(--composer-padding))]",
					)}
				>
					{src ? (
						<img
							src={src}
							alt="Attachment preview"
							className="aui-attachment-tile-image size-full object-cover"
						/>
					) : (
						<FileTextIcon className="aui-attachment-tile-fallback-icon text-muted-foreground/80 stroke-[1.5]" />
					)}
					{isUploading ? (
						<span
							aria-hidden="true"
							className="aui-attachment-tile-uploading bg-background/60 absolute inset-0 flex items-center justify-center backdrop-blur-[2px]"
						>
							<Spinner className="text-muted-foreground size-4" />
						</span>
					) : null}
					{isError ? (
						<span
							aria-hidden="true"
							className="aui-attachment-tile-error bg-background/70 absolute inset-0 flex items-center justify-center backdrop-blur-[2px]"
						>
							<CircleAlertIcon className="text-destructive size-4" />
						</span>
					) : null}
				</AttachmentMedia>
				{isImage ? null : (
					<AttachmentContent className="max-w-40">
						<AttachmentTitle>{name}</AttachmentTitle>
						<AttachmentDescription>{errorMessage ?? KIND_LABEL[kind]}</AttachmentDescription>
					</AttachmentContent>
				)}
				<TooltipTrigger
					render={
						<AttachmentTrigger
							ref={triggerRef}
							onClick={onOpen}
							aria-label={label}
							data-qa-id="chat-attachment-tile"
							className={cn(
								"aui-attachment-tile focus-visible:ring-ring/50 rounded-[inherit] focus-visible:ring-3",
								openable ? "cursor-zoom-in" : "cursor-default",
							)}
						/>
					}
				/>
				{onRemove ? (
					<AttachmentActions className="absolute! end-1 top-1">
						<TooltipIconButton
							tooltip="Remove file"
							side="top"
							onClick={onRemove}
							className="aui-attachment-tile-remove size-5 rounded-full bg-black/50! text-white backdrop-blur-sm after:absolute after:-inset-1.5 hover:bg-black/70! hover:text-white! active:scale-[0.96] motion-reduce:transition-none"
						>
							<XIcon className="aui-attachment-remove-icon size-3 stroke-[2.5]" />
						</TooltipIconButton>
					</AttachmentActions>
				) : null}
				{viewer}
			</Attachment>
			<TooltipContent side="top">
				{name}
				{errorMessage ? <p className="aui-attachment-error-message">{errorMessage}</p> : null}
			</TooltipContent>
		</Tooltip>
	);
};

const SentAttachment: FC<{ file: MessageFile }> = ({ file }) => {
	const isImage = file.mime.startsWith("image/");
	const { ref, open, lightbox, available } = useLightboxItem(
		isImage ? { kind: "image", src: file.url, alt: file.name, filename: file.name } : null,
		{ gallery: true },
	);
	return (
		<AttachmentTile
			name={file.name}
			kind={isImage ? "image" : "file"}
			src={isImage ? file.url : undefined}
			triggerRef={ref}
			onOpen={open}
			openable={available}
			viewer={lightbox}
			className={cn(isImage && "aui-attachment-root-message only:w-24 only:*:first:size-24")}
		/>
	);
};

/** A user message's sent files; images join the transcript's lightbox gallery. */
export const UserMessageAttachments: FC<{ files: readonly MessageFile[] }> = ({ files }) => {
	return (
		<div className="aui-user-message-attachments-end col-span-full col-start-1 row-start-1 flex w-full flex-row flex-wrap justify-end gap-2">
			{files.map((file) => (
				<SentAttachment key={file.id} file={file} />
			))}
		</div>
	);
};
