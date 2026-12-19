import { useEffect, useState } from "react";
import { ExternalLinkIcon } from "lucide-react";

import { KernelOs } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";
import type {
	MessageActionDestination,
	MessageActionProps,
} from "@kilo-desktop/plugin-chat/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@kilo-desktop/ui/components/dialog";
import { Field, FieldLabel } from "@kilo-desktop/ui/components/field";
import { Input } from "@kilo-desktop/ui/components/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@kilo-desktop/ui/components/select";

import { Textarea } from "@kilo-desktop/ui/components/textarea";
import { publishReply, suggestedTitle, UnsupportedMarkdown } from "./publish-reply";

function label(destination: MessageActionDestination) {
	return `${new URL(destination.url).host} (${destination.id})`;
}

export function PublishReplyDialog(props: MessageActionProps) {
	const { mcp, close, messageId } = props;
	const [markdown, setMarkdown] = useState(props.markdown);
	const os = useDomainObject(KernelOs);
	const [title, setTitle] = useState(() => suggestedTitle(markdown));
	const [servers, setServers] = useState<MessageActionDestination[]>();
	const [selected, setSelected] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [link, setLink] = useState<string>();
	const [error, setError] = useState<string>();
	const destination =
		servers?.length === 1 ? servers[0] : servers?.find((server) => server.id === selected);

	useEffect(() => {
		if (!mcp) return;
		let active = true;
		mcp.destinations().then(
			(entries) => {
				if (active) setServers(entries);
			},
			() => {
				if (active)
					setError("Could not check your Pages connections. Reopen this menu to try again.");
			},
		);
		return () => {
			active = false;
		};
	}, [mcp]);

	async function publish() {
		if (!mcp || !destination || !title.trim() || !markdown.trim() || busy || link) return;
		setBusy(true);
		setError(undefined);
		try {
			setLink(await publishReply(mcp.call, destination, { messageId, markdown }, title.trim()));
		} catch (cause) {
			setError(
				cause instanceof UnsupportedMarkdown
					? "Pages cannot import this Markdown. Remove unsupported formatting such as HTML and try again."
					: "Could not confirm publication. Check your connection and write access, then retry without changing the content.",
			);
		}
		setBusy(false);
	}

	async function openPage() {
		if (!link || !os) return;
		const opened = await os.methods.openExternal({ url: link }).catch(() => false);
		if (opened) close();
		else setError("Could not open the browser. Use the link above.");
	}

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !busy) close();
			}}
		>
			<DialogContent
				data-qa-id="pages-publish-dialog"
				className="max-h-[90vh] overflow-y-auto sm:max-w-md"
				showCloseButton={false}
			>
				<form
					className="contents"
					onSubmit={(event) => {
						event.preventDefault();
						void publish();
					}}
				>
					<DialogHeader>
						<DialogTitle>{link ? "Page created" : "Publish to Pages"}</DialogTitle>
						<DialogDescription>
							{link ? title.trim() : "Create a private Page in Your items from this reply only."}
						</DialogDescription>
					</DialogHeader>
					{link ? (
						<p className="text-muted-foreground break-all select-text">{link}</p>
					) : !mcp || servers?.length === 0 ? (
						<p role="status">
							Connect a global Pages MCP server and sign in, then reopen Publish to Pages.
						</p>
					) : !servers ? (
						error ? null : (
							<p role="status">Checking Pages connections...</p>
						)
					) : (
						<>
							<Field>
								<FieldLabel htmlFor="pages-title">Page title</FieldLabel>
								<Input
									id="pages-title"
									data-qa-id="pages-title"
									autoFocus
									maxLength={59}
									value={title}
									disabled={busy}
									onChange={(event) => setTitle(event.target.value)}
								/>
							</Field>
							<Field>
								<FieldLabel htmlFor="pages-markdown">Markdown</FieldLabel>
								<Textarea
									id="pages-markdown"
									data-qa-id="pages-markdown"
									className="max-h-56 min-h-28 font-mono"
									value={markdown}
									disabled={busy}
									onChange={(event) => setMarkdown(event.target.value)}
								/>
							</Field>
							{servers.length === 1 && destination ? (
								<p className="text-muted-foreground break-all">{label(destination)}</p>
							) : (
								<Field>
									<FieldLabel htmlFor="pages-destination">Destination</FieldLabel>
									<Select value={selected} onValueChange={setSelected} disabled={busy}>
										<SelectTrigger
											id="pages-destination"
											data-qa-id="pages-destination"
											className="w-full"
										>
											<SelectValue placeholder="Choose a Pages connection">
												{destination ? label(destination) : undefined}
											</SelectValue>
										</SelectTrigger>
										<SelectContent>
											{servers.map((server) => (
												<SelectItem
													key={server.id}
													value={server.id}
													data-qa-id={`pages-server-${server.id}`}
												>
													{label(server)}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</Field>
							)}
						</>
					)}
					{error && (
						<p role="alert" className="text-destructive">
							{error}
						</p>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={busy}
							onClick={close}
							data-qa-id="pages-dismiss"
						>
							{link ? "Done" : "Cancel"}
						</Button>
						{link ? (
							os && (
								<Button type="button" onClick={openPage} data-qa-id="pages-open">
									<ExternalLinkIcon />
									Open page
								</Button>
							)
						) : servers?.length ? (
							<Button
								type="submit"
								disabled={!title.trim() || !markdown.trim() || !destination || busy}
								data-qa-id="pages-create"
							>
								{busy ? "Creating..." : "Create page"}
							</Button>
						) : null}
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
