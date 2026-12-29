import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Composer } from "@kilo-desktop/plugin-chat/contracts";
import { evidenceLinks } from "@kilo-desktop/plugin-core/contracts";
import { Workspaces } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { ButtonGroup } from "@kilo-desktop/ui/components/button-group";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import { type Card, Tasks } from "../contracts";
import { reportFailure } from "./report-failure";
import { slackPlainText } from "./slack-text";
import { WorkspaceIcon, WorkspaceMenu } from "./WorkspaceMenu";

function sessionPrompt({ action, title, why, evidence, message, manual, note }: Card) {
	if (manual) return note ? `${title}\n\n${note}` : title;
	const links = evidence.flatMap(evidenceLinks);
	return [
		`Help me with this task: ${title}`,
		`Goal: ${action}`,
		...(message
			? [
					`Slack message from ${message.author} (${message.direct ? "direct message" : `#${message.conversation}`}):\n${slackPlainText(message.text).replace(/^/gm, "> ")}`,
				]
			: []),
		...(why ? [`Context, written to me: ${why}`] : []),
		`Sources:\n${[...new Set(links)].map((url) => `- ${url}`).join("\n")}`,
	].join("\n\n");
}

/**
 * Drafts the task in a new session. The text comes from other people's messages,
 * so the person reviews and sends it: Activity never prompts an agent with tools itself.
 * The task moves to In progress with the session.
 */
export function StartSession({ card }: { readonly card: Card }) {
	const composer = useDomainObject(Composer);
	const tasks = useDomainObject(Tasks);
	const workspaces = useDomainObjectState(Workspaces, (state) => state.workspaces) ?? [];
	const [status, setStatus] = useState<"idle" | "starting" | "failed">("idle");
	if (!composer || !tasks) return null;
	const starting = status === "starting";
	const workspace = workspaces.find(({ id }) => id === card.workspaceId);
	const workspaceId = workspace?.id ?? null;
	const label = workspace ? `${card.action} in ${workspace.name}` : card.action;
	const { id } = card;
	const draft = async () => {
		const files = await Promise.all(
			(card.attachments ?? []).map((attachment) =>
				tasks.methods.readAttachment({ id, attachmentId: attachment.id }),
			),
		);
		return composer.methods.startChat({
			text: sessionPrompt(card),
			workspaceId,
			...(files.length > 0 && { files }),
		});
	};
	const start = () => {
		setStatus("starting");
		draft().then(
			({ workSessionId }) => {
				setStatus("idle");
				tasks.methods
					.startTask({ id, workSessionId })
					.catch(reportFailure("Could not move the task to In progress"));
			},
			() => setStatus("failed"),
		);
	};
	return (
		<div className="flex flex-wrap items-center gap-2">
			<ButtonGroup aria-label="Start session" className="max-w-full">
				<Button
					size="sm"
					variant="outline"
					className="min-w-0 shrink font-normal"
					title={label}
					disabled={starting}
					data-qa-id={`activity-start-${card.id}`}
					onClick={start}
				>
					{starting && <Spinner aria-hidden />}
					<span className="truncate">
						{card.action}
						{workspace && (
							<>
								<span className="text-muted-foreground"> in </span>
								<WorkspaceIcon
									workspace={workspace}
									className="mr-0.5 ml-1 inline align-[-0.15em]"
								/>{" "}
								<span className="text-foreground font-semibold">{workspace.name}</span>
							</>
						)}
					</span>
				</Button>
				{workspaces.length > 0 && (
					<WorkspaceMenu
						workspaces={workspaces}
						selected={workspaceId}
						onSelect={(next) =>
							void tasks.methods
								.setWorkspace({ id, workspaceId: next })
								.catch(reportFailure("Could not change the workspace"))
						}
						trigger={
							<Button
								size="icon-sm"
								variant="outline"
								aria-label="Choose workspace"
								disabled={starting}
								data-qa-id={`activity-workspace-${id}`}
							/>
						}
					>
						<ChevronDownIcon aria-hidden />
					</WorkspaceMenu>
				)}
			</ButtonGroup>
			{status === "failed" && (
				<p role="alert" className="text-destructive text-xs">
					Could not start a session. Try again.
				</p>
			)}
		</div>
	);
}
