import { KernelSystem } from "@kilo-desktop/kernel";
import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldLabel,
} from "@kilo-desktop/ui/components/field";
import { Switch } from "@kilo-desktop/ui/components/switch";

import type { ActivityState } from "../contracts";
import { time } from "./Sources";

export function BackgroundChecks({
	background: { enabled, nextCheckAt },
	disabled,
	onChange,
}: {
	readonly background: ActivityState["background"];
	readonly disabled: boolean;
	readonly onChange: (enabled: boolean) => void;
}) {
	const online = useDomainObjectState(KernelSystem, (system) => system.online) ?? true;
	return (
		<Field orientation="horizontal" data-disabled={disabled || undefined}>
			<FieldContent>
				<FieldLabel htmlFor="activity-background-checks">Background checks</FieldLabel>
				<FieldDescription id="activity-background-description" className="text-xs">
					Checks every 90 minutes while Kilo is running. Each check uses your selected model.
				</FieldDescription>
				{enabled && (
					<p role="status" className="text-muted-foreground text-xs">
						{online
							? nextCheckAt !== undefined && `Next check ${time.format(nextCheckAt)}`
							: "Paused while you are offline"}
					</p>
				)}
			</FieldContent>
			<Switch
				id="activity-background-checks"
				data-qa-id="activity-background-checks"
				aria-describedby="activity-background-description"
				checked={enabled}
				disabled={disabled}
				onCheckedChange={onChange}
			/>
		</Field>
	);
}
