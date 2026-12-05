import {
	queuePreview,
	type PreparedText,
	type PromptQueueItem,
	type PromptPart as QueuedPromptPart,
	type QueuedPrompt,
} from "../../contracts";
import { slashCommandFromPromptArgs } from "../slash-commands/kilo-slash-command";
import type { ComposerPrompt } from "./chat-actions";
import type { PromptOptions, PromptPart } from "./prompt-options";

/** Above this, an image attachment shows in the queue as a file, not its picture. */
const MAX_PREVIEW_IMAGE_LENGTH = 256 * 1024;

/** What a queued prompt needs from the window that queues it. */
export type QueuePromptOptions = Pick<
	PromptOptions,
	"getAgent" | "getModel" | "getVariant" | "getSystem" | "getKnownCommandNames" | "resolveParts"
>;

/** The message's files as Kilo prompt parts. */
function fileParts(message: ComposerPrompt): PromptPart[] {
	return message.files.map((file) => ({
		type: "file",
		filename: file.name,
		mime: file.mime,
		url: file.url,
	}));
}

/** Parts as a queued prompt carries them: text, and files as URLs; anything else is dropped. */
export function toQueuedParts(parts: readonly PromptPart[]): QueuedPromptPart[] {
	return parts.flatMap((part): QueuedPromptPart[] => {
		if (part.type === "text" && typeof part.text === "string") {
			return [{ type: "text", text: part.text }];
		}
		if (part.type === "file" && typeof part.mime === "string" && typeof part.url === "string") {
			return [
				{
					type: "file",
					mime: part.mime,
					url: part.url,
					...(typeof part.filename === "string" ? { filename: part.filename } : {}),
				},
			];
		}
		return [];
	});
}

function attachmentPreview(message: ComposerPrompt): QueuedPrompt["attachmentPreview"] {
	const file = message.files[0];
	if (!file) return undefined;
	const src = file.mime.startsWith("image/") ? file.url : undefined;
	return {
		name: file.name,
		...(src && src.length <= MAX_PREVIEW_IMAGE_LENGTH ? { src } : {}),
	};
}

/** The message as its queue line, before it is prepared. */
export function queueItemOf(message: ComposerPrompt): Omit<PromptQueueItem, "id"> {
	const { text } = message;
	const preview = attachmentPreview(message);
	return {
		prompt: queuePreview({ text, attachmentParts: toQueuedParts(fileParts(message)) }),
		text,
		...(preview ? { attachmentPreview: preview } : {}),
	};
}

/**
 * Text as the window sends it: mention chips resolved to their context, and
 * a known `/command args` found in the result (as `withPromptOptions` does at
 * send time).
 */
export async function prepareText(
	text: string,
	options: QueuePromptOptions,
): Promise<PreparedText> {
	const raw: PromptPart[] = text ? [{ type: "text", text }] : [];
	const textParts = options.resolveParts ? [...(await options.resolveParts(raw))] : raw;
	const draft = slashCommandFromPromptArgs(
		{ parts: textParts },
		options.getKnownCommandNames?.() ?? [],
	);
	return {
		text,
		textParts: toQueuedParts(textParts),
		...(draft ? { command: { name: draft.command, arguments: draft.arguments } } : {}),
	};
}

/**
 * The message as a prompt the queue can send later from main: what the
 * composer holds now (agent, model, variant), the chat's system prompt, its
 * text prepared and its files as data URLs. A local model is loaded when the
 * prompt reaches the Local Model Server, so it isn't prepared here.
 */
export async function prepareQueuedPrompt(
	message: ComposerPrompt,
	chatId: string,
	options: QueuePromptOptions,
): Promise<QueuedPrompt> {
	const [text, system] = await Promise.all([
		prepareText(message.text, options),
		options.getSystem?.(chatId),
	]);
	const agent = options.getAgent?.();
	const model = options.getModel?.();
	const variant = options.getVariant?.();
	const preview = attachmentPreview(message);
	return {
		...text,
		attachmentParts: toQueuedParts(fileParts(message)),
		...(preview ? { attachmentPreview: preview } : {}),
		...(agent ? { agent } : {}),
		...(model ? { model: { aiProviderId: model.providerID, modelId: model.modelID } } : {}),
		...(variant ? { variant } : {}),
		...(system ? { system } : {}),
	};
}
