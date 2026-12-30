import { useState } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@kilo-desktop/ui/components/dialog";
import { Input } from "@kilo-desktop/ui/components/input";

export function RenamePaneDialog({
	label,
	initialTitle,
	save,
	close,
}: {
	label: string;
	initialTitle: string;
	save: (title: string) => Promise<void>;
	close: () => void;
}) {
	const [startingTitle] = useState(initialTitle);
	const [value, setValue] = useState(startingTitle);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string>();
	const name = value.trim();
	const submit = async () => {
		if (!name || saving) return;
		if (name === startingTitle) return close();
		setSaving(true);
		setError(undefined);
		try {
			await save(name);
			close();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not save the new name.");
			setSaving(false);
		}
	};
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !saving) close();
			}}
		>
			<DialogContent className="sm:max-w-sm" showCloseButton={false}>
				<DialogHeader>
					<DialogTitle>{label}</DialogTitle>
				</DialogHeader>
				<form
					className="grid gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						void submit();
					}}
				>
					<Input
						data-qa-id="pane-rename-input"
						aria-label={label}
						value={value}
						readOnly={saving}
						onFocus={(event) => event.target.select()}
						onChange={(event) => setValue(event.target.value)}
					/>
					{error && (
						<p role="alert" className="text-destructive text-sm">
							{error}
						</p>
					)}
					<DialogFooter>
						<Button
							data-qa-id="pane-rename-cancel"
							type="button"
							variant="outline"
							disabled={saving}
							onClick={close}
						>
							Cancel
						</Button>
						<Button data-qa-id="pane-rename-save" type="submit" disabled={!name || saving}>
							Rename
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
