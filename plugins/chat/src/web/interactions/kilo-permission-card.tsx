import { useEffect, useState } from "react";
import type { PermissionRequest } from "@kilocode/client";
import { CircleAlertIcon, ShieldAlertIcon } from "lucide-react";

import { Badge } from "@kilo-desktop/ui/components/badge";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemMedia,
	ItemTitle,
} from "@kilo-desktop/ui/components/item";
import { Kbd } from "@kilo-desktop/ui/components/kbd";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import { RenderContribution, useDomainObject } from "@kilo-desktop/kernel/web";
import { Chats } from "@kilo-desktop/plugin-core/contracts";

import type {
	PermissionDetailProps,
	PermissionInteraction,
	PermissionRendererImplementation,
} from "../../contracts";
import { useSettlePermission } from "../runtime/chat-connection";
import { useChatStore, useSessionMessages } from "../runtime/store/hooks";
import type { PermissionReply } from "../runtime/store/types";
import { ComposerShell } from "../thread/composer-shelf";
import {
	findPermissionToolArgs,
	presentPermission,
	toolKeyOf,
	useDesktopTools,
	usePermissionRenderers,
} from "./permission-renderers";
import type { SubagentOrigin } from "./pending-interactions";
import { visiblePermissionPatterns } from "./permission-labels";

const selectDetail = (implementation: PermissionRendererImplementation) =>
	implementation.PermissionDetail;

/** A tool's friendlier name for itself (`metadata.toolName`), when it gave one. */
const toolNameOf = (request: PermissionRequest): string | undefined => {
	const name = request.metadata?.["toolName"];
	return typeof name === "string" && name.length > 0 ? name : undefined;
};

/** Whether the server still lists `request`; true when it can't be asked. */
async function stillPending(
	chats: DomainObjectHandle<typeof Chats> | null,
	request: PermissionRequest,
): Promise<boolean> {
	if (!chats) return true;
	try {
		const pending = await chats.methods.permissionRequests({ id: request.sessionID });
		return pending.some((candidate) => candidate.id === request.id);
	} catch {
		return true;
	}
}

const isPlainEnter = (event: KeyboardEvent) =>
	event.key === "Enter" &&
	!event.shiftKey &&
	!event.ctrlKey &&
	!event.metaKey &&
	!event.altKey &&
	!event.repeat &&
	!event.isComposing;

const INTERACTIVE_TARGET =
	'button, input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/**
 * A permission request waiting on the person, in the Confirmation style
 * (what asks, what for, then Reject / Always allow / Allow once). The reply
 * goes through the window's `ChatStore` to the session that asked (a
 * subagent's request to its own session), which settles the request when
 * the server takes it. When a reply fails and the server no longer lists the
 * request (it was answered while the window wasn't listening), the card is
 * dropped as stale.
 */
export const KiloPermissionCard = ({
	request,
	origin,
	acceptOnEnter = true,
}: {
	request: PermissionRequest;
	/** Set when a subagent, not the chat's own session, raised the request. */
	origin?: SubagentOrigin | undefined;
	/** Whether this card owns the Enter shortcut (only one visible surface may). */
	acceptOnEnter?: boolean;
}) => {
	const store = useChatStore();
	const chats = useDomainObject(Chats);
	const settlePermission = useSettlePermission();
	const [submittingReply, setSubmittingReply] = useState<PermissionReply | null>(null);
	const [error, setError] = useState<string | null>(null);

	const submitReply = async (nextReply: PermissionReply) => {
		if (!store) {
			setError("Kilo isn't available right now.");
			return;
		}
		setSubmittingReply(nextReply);
		setError(null);

		try {
			await store.replyToPermission(request.sessionID, request.id, nextReply);
		} catch (err) {
			if (settlePermission && !(await stillPending(chats, request))) {
				// Answered or dropped while this window wasn't listening: the card is stale.
				settlePermission(request.id, request.sessionID);
				// Settling unmounts the card; if it somehow stays, it must stay answerable.
				setSubmittingReply(null);
				return;
			}
			setError(err instanceof Error ? err.message : "Could not submit the reply.");
			setSubmittingReply(null);
		}
	};

	useEffect(() => {
		if (!acceptOnEnter) return;
		const acceptOnEnterKey = (event: KeyboardEvent) => {
			if (!isPlainEnter(event) || submittingReply !== null) return;
			if (event.target instanceof Element && event.target.closest(INTERACTIVE_TARGET)) return;
			event.preventDefault();
			void submitReply("once");
		};

		document.addEventListener("keydown", acceptOnEnterKey);
		return () => document.removeEventListener("keydown", acceptOnEnterKey);
	});

	const permissionLabel = toolNameOf(request) ?? request.action;
	// The request carries no arguments, so read them from the call it names.
	const messages = useSessionMessages(request.sessionID);
	const args = findPermissionToolArgs(messages, request.source);
	const renderers = usePermissionRenderers();
	const tools = useDesktopTools();
	const toolKey = toolKeyOf(tools, request.action);
	// A bare `*` (a tool-level rule's wildcard) means nothing to the person.
	const patterns = visiblePermissionPatterns(request.resources);
	const save = request.save ?? [];
	const metadata = request.metadata ?? {};
	// Renderers see Kilo's action name; the label may be a tool's friendlier `metadata.toolName`.
	const interaction: PermissionInteraction = {
		action: request.action,
		...(toolKey ? { toolKey } : {}),
		resources: patterns,
		...(save.length > 0 ? { save } : {}),
		metadata,
		args,
	};
	const presentation = presentPermission(renderers, interaction);
	const shownPatterns = presentation.showResources ? patterns : [];
	const description = metadata["description"];
	// "Always allow" remembers exactly `request.save`; Kilo ignores it without one, so it would only
	// act as "Allow once". A contribution may withhold it so the request is answered one call at a time.
	const canRemember = save.length > 0 && presentation.allowAlways;
	const requester = origin
		? origin.title
			? `The subagent “${origin.title}” is`
			: "A subagent is"
		: "The agent is";
	const busy = submittingReply !== null;
	const replySpinner = (reply: PermissionReply) =>
		submittingReply === reply ? <Spinner data-icon="inline-start" aria-hidden="true" /> : null;

	return (
		<ComposerShell className="text-card-foreground gap-4 p-4" data-qa-id="kilo-permission-card">
			<Item size="sm" className="items-start p-0">
				<ItemMedia variant="icon" className="text-warning mt-0.5">
					<ShieldAlertIcon />
				</ItemMedia>
				<ItemContent className="min-w-0 gap-1.5">
					<div className="flex min-h-[1lh] items-center justify-between gap-3">
						<span className="text-muted-foreground truncate text-xs font-medium">
							{origin ? "Subagent permission request" : "Permission request"}
						</span>
						<Badge variant="outline">{permissionLabel}</Badge>
					</div>
					<ItemTitle
						role="heading"
						aria-level={3}
						className="line-clamp-none w-full text-base tracking-tight text-pretty"
					>
						{request.message ?? `Allow ${presentation.title ?? permissionLabel}?`}
					</ItemTitle>
					<ItemDescription className="line-clamp-none text-pretty">
						{typeof description === "string"
							? description
							: `${requester} requesting permission to use ${permissionLabel}.`}
					</ItemDescription>
				</ItemContent>
			</Item>

			{shownPatterns.length > 0 && (
				<div className="grid min-w-0 gap-2">
					{shownPatterns.map((pattern) => (
						<div
							key={pattern}
							className="border-input dark:bg-input/20 min-w-0 rounded-lg border bg-transparent px-3 py-2.5 text-sm"
						>
							<code className="block truncate font-mono">{pattern}</code>
						</div>
					))}
				</div>
			)}

			{presentation.details.map((contribution) => (
				<RenderContribution<PermissionDetailProps>
					key={contribution.key}
					contribution={contribution}
					props={{ request: interaction }}
					select={selectDetail}
				/>
			))}

			<div className="flex flex-col items-center gap-2">
				<div className="flex w-full items-center justify-between gap-2">
					<Button
						variant="ghost"
						onClick={() => void submitReply("reject")}
						disabled={busy}
						data-qa-id="kilo-permission-reject"
					>
						{replySpinner("reject")}
						Reject
					</Button>
					<ItemActions>
						{canRemember ? (
							<Button
								variant="outline"
								onClick={() => void submitReply("always")}
								disabled={busy}
								data-qa-id="kilo-permission-always"
							>
								{replySpinner("always")}
								Always allow
							</Button>
						) : null}
						<Button
							onClick={() => void submitReply("once")}
							disabled={busy}
							data-qa-id="kilo-permission-once"
						>
							{replySpinner("once")}
							Allow once
							{acceptOnEnter ? (
								<Kbd
									aria-hidden="true"
									data-icon="inline-end"
									className="bg-primary-foreground/15 text-primary-foreground"
								>
									↵
								</Kbd>
							) : null}
						</Button>
					</ItemActions>
				</div>
				{error ? (
					<div className="text-destructive flex min-w-0 items-center gap-2 text-xs">
						<CircleAlertIcon className="size-3.5 shrink-0" />
						<span className="truncate">{error}</span>
					</div>
				) : null}
			</div>
		</ComposerShell>
	);
};
