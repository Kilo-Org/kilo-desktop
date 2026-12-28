import {
	KernelError,
	type DomainObjectAccess,
	type DomainObjectHandle,
	type KernelLogger,
} from "@kilo-desktop/kernel";
import { Chats, type ChatSummary } from "@kilo-desktop/plugin-core/contracts";
import { Panes, WorkSessions } from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	AGENT_PANE_KIND,
	chatPaneObject,
	Drafts,
	type OpenAgentPaneInput,
	type StartAgentPaneInput,
} from "../../contracts";
import { chatSystemPrompt } from "../../shared/system-prompt";

export interface AgentPanesContext {
	readonly domainObjects: DomainObjectAccess;
	readonly logger: KernelLogger;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const leftovers = new WeakMap<object, string>();

/**
 * The chat a failed `startAgent` couldn't delete. Known only in main, where a
 * method's error reaches its caller as it was thrown: `start_agent` keeps
 * counting that chat against its caller's limit.
 */
export function leftoverChatId(error: unknown): string | undefined {
	return typeof error === "object" && error !== null ? leftovers.get(error) : undefined;
}

function requirePanes({ domainObjects }: AgentPanesContext): DomainObjectHandle<typeof Panes> {
	const panes = domainObjects.get(Panes);
	if (!panes) throw new KernelError("UNAVAILABLE", "The session's panes are unavailable.");
	return panes;
}

/** The system prompt the agent pane sends too; a chat configuration that can't be read adds nothing. */
async function systemPrompt(
	chats: DomainObjectHandle<typeof Chats>,
	workSessionId: string,
	{ id, workspaceId, directory, workspaceFolders }: ChatSummary,
): Promise<string> {
	const config = await chats.methods
		.chatConfig({ chatId: id, workSessionId, workspaceId, directory })
		.catch(() => undefined);
	return chatSystemPrompt(workspaceFolders, config?.instructions ?? []);
}

/** `chat-panes.startAgent`. */
export async function startAgent(
	context: AgentPanesContext,
	input: StartAgentPaneInput,
): Promise<{ chatId: string; paneId: string; title: string }> {
	const { workSessionId, prompt, title, agent, model, placement, activate } = input;
	const panes = requirePanes(context);
	const chats = context.domainObjects.get(Chats);
	const workSessions = context.domainObjects.get(WorkSessions);
	if (!chats || !workSessions) {
		throw new KernelError("UNAVAILABLE", "Chats are unavailable right now.");
	}
	const choice = { ...(agent ? { agent } : {}), ...(model ? { model } : {}) };
	const chat = await workSessions.methods.createChat({
		id: workSessionId,
		...choice,
		...(title ? { title } : {}),
		...(input.startedByChatId ? { startedByChatId: input.startedByChatId } : {}),
	});
	let paneId: string | undefined;
	try {
		const pane = await panes.methods.open({
			workSessionId,
			kind: AGENT_PANE_KIND,
			object: chatPaneObject(chat.id),
			placement: placement ?? "group",
			...(activate === undefined ? {} : { activate }),
			...(title ? { title } : {}),
		});
		paneId = pane.id;
		await chats.methods.prompt({
			chatId: chat.id,
			parts: [{ type: "text", text: prompt }],
			system: await systemPrompt(chats, workSessionId, chat),
			...choice,
		});
		return { chatId: chat.id, paneId, title: pane.title };
	} catch (error) {
		if (paneId) {
			await panes.methods.close({ workSessionId, paneId }).catch((cleanup: unknown) => {
				context.logger.warn("failed to close the pane of an agent that didn't start", {
					workSessionId,
					paneId,
					error: errorText(cleanup),
				});
			});
		}
		await chats.methods.delete({ id: chat.id }).catch((cleanup: unknown) => {
			if (typeof error === "object" && error !== null) leftovers.set(error, chat.id);
			context.logger.warn("failed to delete the chat of an agent that didn't start", {
				workSessionId,
				chatId: chat.id,
				error: errorText(cleanup),
			});
		});
		throw error;
	}
}

/**
 * `chat-panes.openAgent`. The draft is saved under the pane's id before the
 * pane shows, so its composer starts with it on first mount.
 */
export async function openAgent(
	context: AgentPanesContext,
	{ workSessionId, title, draft, placement }: OpenAgentPaneInput,
): Promise<{ paneId: string; title: string }> {
	const panes = requirePanes(context);
	const paneId = `pane_${crypto.randomUUID()}`;
	const drafts = draft ? context.domainObjects.get(Drafts) : null;
	try {
		if (draft) await drafts?.methods.setText({ workSessionId, paneId, text: draft });
		const pane = await panes.methods.open({
			workSessionId,
			kind: AGENT_PANE_KIND,
			paneId,
			placement: placement ?? "group",
			...(title ? { title } : {}),
		});
		return { paneId: pane.id, title: pane.title };
	} catch (error) {
		await drafts?.methods.setText({ workSessionId, paneId, text: "" }).catch((cleanup: unknown) => {
			context.logger.warn("failed to clear the draft of an agent pane that didn't open", {
				workSessionId,
				paneId,
				error: errorText(cleanup),
			});
		});
		throw error;
	}
}
