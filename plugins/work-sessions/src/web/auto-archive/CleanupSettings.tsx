import { RenderContribution, useExtensions } from "@kilo-desktop/kernel/web";
import {
	FieldContent,
	FieldDescription,
	FieldLegend,
	FieldSet,
} from "@kilo-desktop/ui/components/field";
import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";

import { CleanupSection } from "../../contracts";

const sectionQaId = (key: string) => `cleanup-section-${key.replace("/", "-")}`;

/**
 * Settings → Cleanup: renders each `kilo.work-sessions/cleanup-section`
 * contribution (Sessions from kilo.work-sessions, Worktrees from kilo.git)
 * under its heading.
 */
export function CleanupSettings() {
	const sections = useExtensions(CleanupSection).filter(
		(section) => section.implementation !== undefined,
	);

	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="cleanup-settings">
			<SettingsPageHeader />
			{sections.map((section) => {
				const id = sectionQaId(section.key);
				const headingId = `${id}-heading`;
				return (
					<FieldSet
						key={section.key}
						className="min-w-0"
						aria-labelledby={headingId}
						data-qa-id={id}
					>
						<FieldContent>
							<FieldLegend id={headingId} variant="label" className="mb-0">
								{section.metadata.title}
							</FieldLegend>
							{section.metadata.description ? (
								<FieldDescription>{section.metadata.description}</FieldDescription>
							) : null}
						</FieldContent>
						<RenderContribution contribution={section} />
					</FieldSet>
				);
			})}
		</div>
	);
}
