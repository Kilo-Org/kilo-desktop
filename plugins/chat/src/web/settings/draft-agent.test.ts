import { describe, expect, it } from "vitest";

import { draftFromAnswer } from "./draft-agent";

describe("drafting an agent from a description", () => {
	it("turns the model's answer into form fields", () => {
		expect(
			draftFromAnswer({
				title: "Accessibility reviewer",
				description: "Reviews UI changes for accessibility issues",
				prompt: "Review changed UI files for WCAG 2.2 AA.",
				access: "read-only",
				paths: [],
				callable: true,
			}),
		).toEqual({
			title: "Accessibility reviewer",
			description: "Reviews UI changes for accessibility issues",
			prompt: "Review changed UI files for WCAG 2.2 AA.",
			access: "read-only",
			paths: [],
			mode: "all",
		});
	});

	it("falls back to safe choices for anything missing or unexpected", () => {
		expect(draftFromAnswer({ title: "  ", access: "root", callable: false })).toEqual({
			title: "New agent",
			description: "",
			prompt: "",
			access: "read-only",
			paths: [],
			mode: "primary",
		});
	});
});
