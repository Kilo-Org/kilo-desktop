import type { KvStore } from "@kilo-desktop/kernel";
import { discoveryMessage, MAX_EVIDENCE } from "@kilo-desktop/plugin-core/contracts";

import { type ActivityState, Tasks } from "../contracts";
import { heldCards, openCards } from "./cards";

type Held = Pick<ActivityState, "cards" | "snoozed">;
export type Checkpoint = {
	agentId: string;
	state: ActivityState;
	/** Apart from `state`, which builds from before to-dos existed must still be able to read. */
	held: Held;
};

// Older checkpoints stored one quote on the task, sometimes after its link rolled off.
const savedCards = Tasks.state.shape.cards.element
	.extend({ message: discoveryMessage.optional() })
	.transform(({ message, ...card }) => {
		if (!message) return card;
		const citation = card.evidence.find((item) => item.url === message.url);
		const first =
			citation?.source === "slack"
				? { ...citation, message }
				: { source: "slack" as const, url: message.url, message };
		return {
			...card,
			evidence: [first, ...card.evidence.filter((item) => item !== citation)].slice(
				0,
				MAX_EVIDENCE,
			),
		};
	})
	.array();
const savedState = Tasks.state.extend({ cards: savedCards });
const heldSchema = savedState.pick({ cards: true, snoozed: true });

export function readCheckpoint(store: KvStore<Checkpoint>, empty: ActivityState): ActivityState {
	const state = savedState.safeParse(store.get("state")).data ?? empty;
	const { cards, snoozed } = heldSchema.safeParse(store.get("held")).data ?? {
		cards: [],
		snoozed: {},
	};
	const ids = new Set(cards.map(({ id }) => id));
	return { ...state, cards: [...state.cards.filter(({ id }) => !ids.has(id)), ...cards], snoozed };
}

export function writeCheckpoint(store: KvStore<Checkpoint>, state: ActivityState) {
	store.set({
		agentId: store.get("agentId"),
		state: { ...state, cards: openCards(state), snoozed: {} },
		held: { cards: heldCards(state), snoozed: state.snoozed },
	});
}
