import { useRef } from "react";

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@kilo-desktop/ui/components/alert-dialog";

interface SwitchToPreviewDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onConfirm: () => void;
}

/**
 * Confirms moving from Stable to Preview. The switch starts updating to the
 * latest Preview right away, and the updater never downgrades, so it can't be
 * walked back until Stable catches up. Cancel holds the initial focus.
 */
export function SwitchToPreviewDialog({
	open,
	onOpenChange,
	onConfirm,
}: SwitchToPreviewDialogProps) {
	const cancelRef = useRef<HTMLButtonElement>(null);
	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent initialFocus={cancelRef} data-qa-id="update-track-preview-dialog">
				<AlertDialogHeader>
					<AlertDialogTitle>Switch to Preview builds?</AlertDialogTitle>
					<AlertDialogDescription>
						Preview builds get new features early and may be less stable. Updates start right away
						with the latest Preview build.
					</AlertDialogDescription>
					<AlertDialogDescription>
						If you switch back to Stable later, you'll stay on Preview until a newer Stable release
						comes out.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel ref={cancelRef} data-qa-id="update-track-preview-cancel">
						Cancel
					</AlertDialogCancel>
					<AlertDialogAction onClick={onConfirm} data-qa-id="update-track-preview-confirm">
						Switch to Preview
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
