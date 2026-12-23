import { DownloadIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Models } from "@kilo-desktop/plugin-core/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	Command,
	CommandEmpty,
	CommandInput,
	CommandItem,
	CommandList,
} from "@kilo-desktop/ui/components/command";
import { Popover, PopoverContent, PopoverTrigger } from "@kilo-desktop/ui/components/popover";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import { modelLabel, type ServerConnection } from "./custom-provider";

type PickerProps = {
	connection: ServerConnection;
	/** The form's models, which can't be picked again. */
	addedIds: readonly string[];
	onAdd(modelIds: readonly string[]): void;
};

type Listing =
	| { readonly status: "loading" }
	| { readonly status: "failed"; readonly message: string }
	| { readonly status: "listed"; readonly modelIds: readonly string[] };

/** Lists the models the form's server offers, to add the ones the person ticks. */
export function ServerModelPicker({
	disabled,
	connection,
	...props
}: PickerProps & { disabled: boolean }) {
	const [open, setOpen] = useState(false);
	/** The form's connection when the picker was opened. */
	const [asked, setAsked] = useState<ServerConnection | null>(null);
	const [attempt, setAttempt] = useState(0);
	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				if (next) setAsked(connection);
				setOpen(next);
			}}
		>
			<PopoverTrigger
				render={
					<Button
						type="button"
						variant="outline"
						size="xs"
						className="w-auto shrink-0"
						disabled={disabled}
						data-qa-id="kilo-providers-load-models"
					/>
				}
			>
				<DownloadIcon data-icon="inline-start" />
				Load models from server
			</PopoverTrigger>
			<PopoverContent
				align="end"
				className="w-96 max-w-[calc(100vw-2rem)] gap-0 p-0"
				data-qa-id="kilo-providers-server-models"
			>
				{asked ? (
					<PickerContent
						key={attempt}
						{...props}
						connection={asked}
						onRetry={() => setAttempt((current) => current + 1)}
						onAdd={(modelIds) => {
							props.onAdd(modelIds);
							setOpen(false);
						}}
					/>
				) : null}
			</PopoverContent>
		</Popover>
	);
}

/** Mounted anew for each opening and retry, which is when it asks the server. */
function PickerContent({
	connection,
	addedIds,
	onAdd,
	onRetry,
}: PickerProps & { onRetry(): void }) {
	const models = useDomainObject(Models);
	const [listing, setListing] = useState<Listing>({ status: "loading" });
	const [query, setQuery] = useState("");
	const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
	const listCustomModels = models?.methods.listCustomModels;

	useEffect(() => {
		if (!listCustomModels) return;
		let active = true;
		listCustomModels(connection).then(
			({ modelIds }) => active && setListing({ status: "listed", modelIds }),
			(error: unknown) =>
				active &&
				setListing({
					status: "failed",
					message: error instanceof Error ? error.message : "Couldn't load the models.",
				}),
		);
		return () => {
			active = false;
		};
	}, [listCustomModels, connection]);

	if (listing.status === "loading") {
		return (
			<p className="text-muted-foreground flex items-center gap-2 p-3" role="status">
				<Spinner aria-hidden="true" />
				Loading models…
			</p>
		);
	}
	if (listing.status === "failed") {
		return (
			<div className="flex flex-col items-start gap-2 p-3">
				<p role="alert" className="break-words" data-qa-id="kilo-providers-server-models-error">
					{listing.message}
				</p>
				<Button
					type="button"
					variant="outline"
					size="xs"
					className="w-auto"
					onClick={onRetry}
					data-qa-id="kilo-providers-server-models-retry"
				>
					Try again
				</Button>
			</div>
		);
	}

	const added = new Set(addedIds);
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	const shown = listing.modelIds.filter((id) =>
		words.every((word) => id.toLowerCase().includes(word)),
	);
	const selectable = shown.filter((id) => !added.has(id));
	const allPicked = selectable.length > 0 && selectable.every((id) => picked.has(id));
	const toggle = (ids: readonly string[], on: boolean) => {
		const next = new Set(picked);
		for (const id of ids) {
			if (on) next.add(id);
			else next.delete(id);
		}
		setPicked(next);
	};

	return (
		<>
			<Command shouldFilter={false} label="Models on the server">
				<CommandInput
					value={query}
					onValueChange={setQuery}
					placeholder="Search models"
					data-qa-id="kilo-providers-server-models-search"
				/>
				<CommandList>
					<CommandEmpty>
						{listing.modelIds.length === 0 ? "The server lists no models." : "No models match."}
					</CommandEmpty>
					{shown.map((id) => (
						<CommandItem
							key={id}
							value={id}
							disabled={added.has(id)}
							data-checked={added.has(id) || picked.has(id)}
							onSelect={() => toggle([id], !picked.has(id))}
							title={id}
							data-qa-id={`kilo-providers-server-model-${id}`}
						>
							<span className="min-w-0 truncate font-mono text-xs">{modelLabel(id)}</span>
							{added.has(id) ? (
								<span className="text-muted-foreground shrink-0 text-xs">Added</span>
							) : null}
						</CommandItem>
					))}
				</CommandList>
			</Command>
			<div className="border-border flex items-center justify-between gap-2 border-t p-2">
				<Button
					type="button"
					variant="ghost"
					size="xs"
					className="w-auto"
					disabled={selectable.length === 0}
					onClick={() => toggle(selectable, !allPicked)}
					data-qa-id="kilo-providers-server-models-all"
				>
					{allPicked ? "Clear selection" : `Select all (${selectable.length})`}
				</Button>
				<Button
					type="button"
					size="xs"
					className="w-auto"
					disabled={picked.size === 0}
					onClick={() => onAdd(listing.modelIds.filter((id) => picked.has(id)))}
					data-qa-id="kilo-providers-server-models-add"
				>
					{picked.size === 0
						? "Add models"
						: `Add ${picked.size} ${picked.size === 1 ? "model" : "models"}`}
				</Button>
			</div>
		</>
	);
}
