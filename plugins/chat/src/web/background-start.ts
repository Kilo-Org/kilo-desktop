import type { CompleteAttachment } from "@assistant-ui/react";

import { KernelError, type DomainObjectAccess } from "@kilo-desktop/kernel";
import { Chats, Models } from "@kilo-desktop/plugin-core/contracts";
import { Panes, WorkSessions } from "@kilo-desktop/plugin-work-sessions/contracts";

import { AGENT_PANE_KIND, chatPaneObject, type AttachedCard } from "../contracts";
import { resolveAgentModel } from "../shared/agent-models";
import { promptInput } from "../shared/prompt-input";
import { createdChatSystemPrompt } from "../shared/system-prompt";
import { cardAttachment } from "./composer/attached-card";
import { KiloAttachmentAdapter } from "./runtime/attachment-adapter";
import { prepareQueuedPrompt } from "./runtime/queued-prompt";

export interface BackgroundStart {
	readonly workspaceId: string | null;
	readonly text: string;
	readonly cards: readonly AttachedCard[];
	readonly files: readonly File[];
}

async function attach(files: readonly File[]) {
	const adapter = new KiloAttachmentAdapter();
	const attachments: CompleteAttachment[] = [];
	const refused: string[] = [];
	const added = await Promise.allSettled(files.map((file) => adapter.add({ file })));
	for (const [index, result] of added.entries()) {
		// The adapter completes each file as it is added; see `KiloAttachmentAdapter`.
		if (result.status === "fulfilled")
			attachments.push(result.value as unknown as CompleteAttachment);
		else refused.push(files[index]!.name);
	}
	return { attachments, refused };
}

/**
 * Starts a chat in a new work session and sends its first message, without
 * showing it: no composer mounts, so what one would add is put together here
 * (the remembered model, the system prompt). Kilo picks the agent, as for any
 * chat that names none. The chat gets its pane now, so opening the work session
 * later shows it. It resolves once the server has the message; when that fails,
 * the work session is removed, so nothing is left that looks started.
 * Files chats can't take are left out and returned by name.
 */
export async function startInBackground(
	domainObjects: DomainObjectAccess,
	{ workspaceId, text, cards, files }: BackgroundStart,
): Promise<{ readonly workSessionId: string; readonly refused: readonly string[] }> {
	const chats = domainObjects.get(Chats);
	const workSessions = domainObjects.get(WorkSessions);
	if (!chats || !workSessions) throw new KernelError("UNAVAILABLE", "Chats aren't available.");
	const { attachments, refused } = await attach(files);
	const message = {
		content: text.trim() ? [{ type: "text" as const, text: text.trim() }] : [],
		attachments: [
			...cards.map((card): CompleteAttachment => ({
				...cardAttachment(card),
				id: crypto.randomUUID(),
				type: "file",
				status: { type: "complete" },
			})),
			...attachments,
		],
	};
	if (!message.content.length && !message.attachments.length)
		throw new KernelError("VALIDATION", "There is nothing to send.");

	const model = resolveAgentModel(domainObjects.get(Models)?.getState(), {});
	const { id: workSessionId } = await workSessions.methods.create({ workspaceId });
	try {
		const title = cards[0]?.title;
		const chat = await workSessions.methods.createChat({
			id: workSessionId,
			...(title && { title }),
			...(model && {
				model: {
					aiProviderId: model.aiProviderId,
					modelId: model.modelId,
					...(model.variant && { variant: model.variant }),
				},
			}),
		});
		await domainObjects.get(Panes)?.methods.open({
			workSessionId,
			kind: AGENT_PANE_KIND,
			object: chatPaneObject(chat.id),
		});
		const prompt = await prepareQueuedPrompt(message, chat.id, {
			getSystem: () => createdChatSystemPrompt(chats, workSessionId, chat),
			getModel: () => model && { providerID: model.aiProviderId, modelID: model.modelId },
			getVariant: () => model?.variant,
		});
		await chats.methods.prompt(promptInput(chat.id, prompt));
	} catch (error) {
		await workSessions.methods
			.remove({ id: workSessionId })
			.catch((cleanup: unknown) =>
				console.warn("[kilo.chat] Could not remove a session that didn't start", cleanup),
			);
		throw error;
	}
	return { workSessionId, refused };
}
