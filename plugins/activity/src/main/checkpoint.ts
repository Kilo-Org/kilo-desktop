import type { KvStore } from "@kilo-desktop/kernel";

import { type ActivityState, Tasks } from "../contracts";
import { heldCards, openCards } from "./cards";

type Held = Pick<ActivityState, "cards" | "snoozed">;
export type Checkpoint = {
	agentId: string;
	state: ActivityState;
	/** Apart from `state`, which builds from before to-dos existed must still be able to read. */
	held: Held;
};

const heldSchema = Tasks.state.pick({ cards: true, snoozed: true });

export function readCheckpoint(store: KvStore<Checkpoint>, empty: ActivityState): ActivityState {
	const state = Tasks.state.safeParse(store.get("state")).data ?? empty;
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
