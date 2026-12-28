import { PaletteIcon } from "lucide-react";

import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
} from "@kilo-desktop/ui/components/select";

import {
	DESKTOP_BACKGROUND_IDS,
	DESKTOP_BACKGROUNDS,
	desktopBackground,
	type DesktopBackgroundId,
} from "./desktop-background";

/** Sits on the desktop itself, underneath every window. */
export function DesktopBackgroundPicker({ value }: { readonly value: DesktopBackgroundId }) {
	return (
		<div className="absolute bottom-2 left-2 z-0">
			<Select
				value={value}
				onValueChange={(next) => {
					if (next) desktopBackground.set(next);
				}}
			>
				<SelectTrigger
					size="sm"
					variant="ghost"
					aria-label="Desktop background"
					title="Desktop background"
					data-qa-id="desktop-background-trigger"
				>
					<PaletteIcon className="text-muted-foreground" />
				</SelectTrigger>
				<SelectContent side="top">
					{DESKTOP_BACKGROUND_IDS.map((id) => (
						<SelectItem key={id} value={id} data-qa-id={`desktop-background-${id}`}>
							{DESKTOP_BACKGROUNDS[id].title}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}
