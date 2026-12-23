import { useState } from "react";

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@kilo-desktop/ui/components/alert-dialog";
import { Button } from "@kilo-desktop/ui/components/button";

export function ConfirmAction({
	id,
	label,
	children,
	onConfirm,
}: {
	readonly id: string;
	readonly label: string;
	readonly children: string;
	readonly onConfirm: () => void;
}) {
	const [open, setOpen] = useState(false);
	return (
		<AlertDialog open={open} onOpenChange={setOpen}>
			<AlertDialogTrigger
				data-qa-id={`activity-${id}`}
				render={<Button size="xs" variant="ghost" />}
			>
				{label}
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>{label}?</AlertDialogTitle>
					<AlertDialogDescription>{children}</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel data-qa-id={`activity-cancel-${id}`}>Cancel</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						data-qa-id={`activity-confirm-${id}`}
						onClick={() => {
							setOpen(false);
							onConfirm();
						}}
					>
						{label}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
