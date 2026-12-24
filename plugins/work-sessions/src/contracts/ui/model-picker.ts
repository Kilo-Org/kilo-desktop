import type { ComponentType } from "react";
import { z } from "zod";

import { defineExtensionPoint, implementation } from "@kilo-desktop/kernel";

/** What workspace settings gives the model picker it shows. */
export interface ModelPickerProps {
	/** The chosen model as `provider/model`, or null for none. */
	readonly value: string | null;
	onChange(model: string): void;
	/** The chosen reasoning effort, when the picker shows effort. */
	readonly effort?: string | null | undefined;
	/** Shows the picker's effort control; left out, the picker only chooses a model. */
	onEffortChange?(effort: string): void;
	readonly disabled?: boolean | undefined;
	readonly "aria-label": string;
}

/**
 * The model picker workspace settings shows for model fields (kilo.chat's,
 * the same one as in the composer). Without one, those fields can't be
 * changed.
 */
export const ModelPicker = defineExtensionPoint({
	id: "kilo.work-sessions/model-picker",
	kind: "exclusive",
	description: "The model picker workspace settings shows for its model fields.",
	metadata: z.object({}),
	implementation: implementation<ComponentType<ModelPickerProps>>("renderer"),
});
