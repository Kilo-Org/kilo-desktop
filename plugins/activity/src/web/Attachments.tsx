import { FileIcon, ImageIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
import { MediaLightbox } from "@kilo-desktop/ui/components/media-lightbox";

import { type Attachment, Tasks } from "../contracts";
import { reportFailure } from "./report-failure";

const isImage = (mime: string) => mime.startsWith("image/");
const kilobytes = new Intl.NumberFormat(undefined, {
	style: "unit",
	unit: "kilobyte",
	maximumFractionDigits: 0,
});
const megabytes = new Intl.NumberFormat(undefined, {
	style: "unit",
	unit: "megabyte",
	maximumFractionDigits: 1,
});

function formatSize(bytes: number) {
	const kb = bytes / 1024;
	return kb < 1024 ? kilobytes.format(Math.ceil(kb)) : megabytes.format(kb / 1024);
}

function AttachmentLabel({ name, mime, size }: Pick<Attachment, "name" | "mime" | "size">) {
	const Icon = isImage(mime) ? ImageIcon : FileIcon;
	return (
		<>
			<Icon aria-hidden data-icon="inline-start" />
			<span className="truncate">{name}</span>
			<span className="text-muted-foreground font-normal">{formatSize(size)}</span>
		</>
	);
}

/** Files picked for a task that isn't saved yet. */
export function PickedFiles({
	files,
	onRemove,
}: {
	readonly files: readonly File[];
	readonly onRemove: (file: File) => void;
}) {
	return (
		<ul aria-label="Attachments" className="flex flex-wrap gap-1.5">
			{files.map((file) => (
				<li
					key={`${file.name}-${file.size}-${file.lastModified}`}
					className="bg-muted flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-lg pr-0.5 pl-2 text-xs [&_svg]:size-3.5 [&_svg]:shrink-0"
				>
					<AttachmentLabel name={file.name} mime={file.type} size={file.size} />
					<Button
						size="icon-xs"
						variant="ghost"
						aria-label={`Remove ${file.name}`}
						onClick={() => onRemove(file)}
					>
						<XIcon aria-hidden />
					</Button>
				</li>
			))}
		</ul>
	);
}

/** A task's files: an image opens here, anything else in the OS file manager. */
export function Attachments({
	taskId,
	attachments,
}: {
	readonly taskId: string;
	readonly attachments: readonly Attachment[];
}) {
	const tasks = useDomainObject(Tasks);
	const [shown, setShown] = useState<{ id: string; name: string; src: string }>();
	const open = async ({ id: attachmentId, mime }: Attachment) => {
		const input = { id: taskId, attachmentId };
		if (!isImage(mime)) {
			await tasks?.methods.revealAttachment(input);
			return;
		}
		const file = await tasks?.methods.readAttachment(input);
		if (file)
			setShown({
				id: attachmentId,
				name: file.name,
				src: `data:${file.mime};base64,${file.data}`,
			});
	};
	return (
		<>
			<ul aria-label="Attachments" className="flex flex-wrap gap-1.5">
				{attachments.map((attachment) => (
					<li key={attachment.id} className="max-w-full">
						<Button
							size="sm"
							variant="secondary"
							className="max-w-full"
							data-qa-id={`activity-attachment-${attachment.id}`}
							onClick={() =>
								void open(attachment).catch(reportFailure("Could not open the attachment"))
							}
						>
							<AttachmentLabel {...attachment} />
						</Button>
					</li>
				))}
			</ul>
			<MediaLightbox
				items={
					shown
						? [
								{
									kind: "image",
									id: shown.id,
									src: shown.src,
									alt: shown.name,
									filename: shown.name,
								},
							]
						: []
				}
				index={0}
				onIndexChange={() => {}}
				open={shown !== undefined}
				onOpenChange={(isOpen) => {
					if (!isOpen) setShown(undefined);
				}}
			/>
		</>
	);
}
