import type { FormInfo } from "@kilocode/client";

/** One question of the question tool's form, in the shape question cards draw. */
export interface KiloQuestion {
	readonly key: string;
	readonly question: string;
	readonly header: string;
	readonly options: readonly { readonly label: string; readonly description?: string }[];
	readonly multiple: boolean;
	readonly custom: boolean;
}

type FieldOption = {
	readonly label?: string;
	readonly value?: unknown;
	readonly description?: string;
};

/** A question form's questions (Kilo's question tool asks one form field per question). */
export const questionsOfForm = (form: FormInfo): KiloQuestion[] =>
	form.fields.map((field) => {
		const options: readonly FieldOption[] =
			"options" in field && Array.isArray(field.options) ? field.options : [];
		return {
			key: field.key,
			question: field.description ?? field.title ?? "",
			header: field.title ?? "",
			options: options.map((option) => ({
				label: option.label ?? String(option.value ?? ""),
				...(option.description ? { description: option.description } : {}),
			})),
			multiple: field.type === "multiselect",
			custom: "custom" in field ? field.custom === true : false,
		};
	});
