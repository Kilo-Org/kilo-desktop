import type { ReactNode } from "react";

import { SettingsSection } from "@kilo-desktop/ui/components/settings-page-header";

export {
	SUMMARY_CARD_EMPTY,
	SUMMARY_CARD_SURFACE,
	SummaryCard,
} from "@kilo-desktop/ui/components/summary-card";

/**
 * A workspace settings section, as in Settings: the small grey heading, an
 * optional note, actions on the right, then its filled card(s).
 */
export function SettingsGroup({
	title,
	description,
	actions,
	children,
	...props
}: {
	title: string;
	description?: ReactNode;
	actions?: ReactNode;
	children: ReactNode;
	"data-qa-id"?: string;
}) {
	return (
		<SettingsSection title={title} actions={actions} {...props}>
			{description ? (
				<p className="text-muted-foreground -mt-1 px-4 text-xs leading-snug">{description}</p>
			) : null}
			{children}
		</SettingsSection>
	);
}
