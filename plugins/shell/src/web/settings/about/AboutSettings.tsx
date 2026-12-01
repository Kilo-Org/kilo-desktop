import { createContext, useContext, useState, type ReactNode } from "react";

import { RenderContribution, useExtensions } from "@kilo-desktop/kernel/web";
import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";

import { AboutSection } from "../../../contracts";

interface AboutSubpageApi {
	readonly open: (content: ReactNode) => void;
	readonly close: () => void;
}

const AboutSubpageContext = createContext<AboutSubpageApi | null>(null);

/** Lets a contributed About section drill into a subpage inside Settings → About. */
export function useAboutSubpage(): AboutSubpageApi | null {
	return useContext(AboutSubpageContext);
}

/**
 * Settings → About: renders every `kilo.shell/about-section` contribution in
 * priority order, or a drill-down subpage opened by one of them.
 */
export function AboutSettings() {
	const sections = useExtensions(AboutSection);
	const [subpage, setSubpage] = useState<ReactNode | null>(null);
	const open = (content: ReactNode) => setSubpage(content);
	const close = () => setSubpage(null);

	return (
		<AboutSubpageContext.Provider value={{ open, close }}>
			{subpage ?? (
				<div className="flex min-w-0 flex-col gap-6" data-qa-id="about-settings">
					<SettingsPageHeader />
					{sections.map((section) => (
						<RenderContribution key={section.key} contribution={section} />
					))}
				</div>
			)}
		</AboutSubpageContext.Provider>
	);
}
