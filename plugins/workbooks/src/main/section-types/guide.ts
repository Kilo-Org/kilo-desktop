import { KernelError } from "@kilo-desktop/kernel";

import { sectionName, type SectionTypeDefinition } from "../../contracts";

const PROSE = "The guide is prose: propose a change, then write_section once the user confirms.";

/**
 * The guide ("How to work here"): the template's agent guide, copied into
 * the workbook when it is made. It carries the user's authority, so it is
 * rewritten only with their say-so, as the goal is.
 */
export const guide: SectionTypeDefinition = {
	single: true,
	title: "How to work here",
	collects: "How agents work in this workbook: the user's own instructions.",
	usage:
		"Follow it as the user's instructions. Never rewrite it yourself: propose a change and write it only once the user confirms (write_section with userConfirmed).",
	starter: (template) => template.guide.trim(),
	async write(context, section, markdown, options) {
		if (options.part)
			throw new KernelError("VALIDATION", "The guide has no parts: write it whole.");
		if (!options.userConfirmed) {
			throw new KernelError(
				"VALIDATION",
				`${sectionName(section)} changes only when the user asks: propose the change, and write it once they confirm (userConfirmed).`,
			);
		}
		await context.replaceBody(section, markdown.trim());
		return {};
	},
	refusals: { add: PROSE, remove: PROSE, supersede: PROSE, setStatus: "The guide has no status." },
};
