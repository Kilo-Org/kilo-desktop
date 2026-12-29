import { ClockIcon } from "lucide-react";
import { type FormEvent, useState } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@kilo-desktop/ui/components/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import { Input } from "@kilo-desktop/ui/components/input";

import { snoozeChoices, toLocalInput, tomorrowMorning } from "./snooze-times";

type OnSnooze = (until: number | null) => void;

/** Mounted while the menu is open, so its times count from when it opened. */
function Choices({ onSnooze }: { readonly onSnooze: OnSnooze }) {
	const [choices] = useState(() => snoozeChoices(new Date()));
	return choices.map(({ label, until, hint }) => (
		<DropdownMenuItem key={label} onClick={() => onSnooze(until && until.getTime())}>
			{label}
			{hint && <span className="text-muted-foreground ml-auto pl-6 tabular-nums">{hint}</span>}
		</DropdownMenuItem>
	));
}

function CustomTime({ onSnooze }: { readonly onSnooze: OnSnooze }) {
	const [now] = useState(() => new Date());
	const [past, setPast] = useState(false);
	const submit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const value = new FormData(event.currentTarget).get("until");
		const until = new Date(String(value)).getTime();
		if (until > Date.now()) onSnooze(until);
		else setPast(true);
	};
	return (
		<form className="flex flex-col gap-4" onSubmit={submit}>
			<DialogHeader>
				<DialogTitle>Snooze until</DialogTitle>
				<DialogDescription>It comes back to where it is now at this time.</DialogDescription>
			</DialogHeader>
			<div className="flex flex-col gap-1.5">
				<Input
					type="datetime-local"
					name="until"
					required
					aria-label="Date and time"
					aria-invalid={past || undefined}
					data-qa-id="activity-snooze-time"
					min={toLocalInput(now)}
					defaultValue={toLocalInput(tomorrowMorning(now))}
				/>
				{past && (
					<p role="alert" className="text-destructive text-xs">
						Choose a time in the future.
					</p>
				)}
			</div>
			<DialogFooter>
				<Button type="submit" data-qa-id="activity-snooze-confirm">
					Snooze
				</Button>
			</DialogFooter>
		</form>
	);
}

export function SnoozeMenu({
	id,
	label,
	onSnooze,
}: {
	readonly id: string;
	readonly label: string;
	readonly onSnooze: OnSnooze;
}) {
	const [choosing, setChoosing] = useState(false);
	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger
					render={
						<Button
							size="icon-sm"
							variant="ghost"
							aria-label={label}
							title={label}
							data-qa-id={`activity-snooze-${id}`}
						/>
					}
				>
					<ClockIcon aria-hidden />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<Choices onSnooze={onSnooze} />
					<DropdownMenuSeparator />
					<DropdownMenuItem onClick={() => setChoosing(true)}>Custom…</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<Dialog open={choosing} onOpenChange={setChoosing}>
				<DialogContent className="sm:max-w-xs">
					<CustomTime
						onSnooze={(until) => {
							setChoosing(false);
							onSnooze(until);
						}}
					/>
				</DialogContent>
			</Dialog>
		</>
	);
}
