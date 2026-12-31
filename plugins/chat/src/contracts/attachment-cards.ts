import type { ComponentType } from "react";
import { z } from "zod";

import { defineExtensionPoint, implementation } from "@kilo-desktop/kernel";

import type { IconComponent } from "./composer";

/**
 * Something attached to a message as a card (an Activity task) instead of
 * being written into its text. It is a snapshot: the card and what the agent
 * gets stay as they were when it was attached, whatever happens to the
 * original.
 */
export const attachedCardSchema = z.object({
	/** The `attachment-card` contribution that draws it (`kilo.activity/task`). */
	kind: z.string().min(1),
	title: z.string().min(1),
	/** What the agent gets. The card shows it to the person on request. */
	text: z.string().min(1),
	/** JSON for the contribution's `Details`, which must check it. */
	data: z.unknown().optional(),
});
export type AttachedCard = z.output<typeof attachedCardSchema>;

export interface AttachmentCardDetailsProps {
	readonly data: unknown;
}

export interface AttachmentCardImplementation {
	readonly icon?: IconComponent;
	/** Drawn under the title, inside a button: nothing in it can be interactive. */
	readonly Details?: ComponentType<AttachmentCardDetailsProps>;
}

/**
 * How one kind of attached card looks, in the composer and on the sent
 * message. kilo.chat draws the frame, the title, Remove and the text the
 * agent gets; a card whose contribution is gone keeps all of those.
 */
export const AttachmentCard = defineExtensionPoint({
	id: "kilo.chat/attachment-card",
	kind: "additive",
	description: "How a kind of card attached to a message looks.",
	metadata: z.object({
		/** What the card is ("Task"), for its accessible name. */
		title: z.string().min(1),
	}),
	implementation: implementation<AttachmentCardImplementation>("renderer", { required: false }),
});
