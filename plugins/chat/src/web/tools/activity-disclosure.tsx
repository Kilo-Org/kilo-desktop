import {
	createContext,
	useContext,
	useEffect,
	useRef,
	useState,
	type FC,
	type PropsWithChildren,
} from "react";

import {
	createDisclosureMemory,
	createDisclosureState,
	transitionDisclosure,
	viewDisclosure,
	type DisclosureCandidate,
	type DisclosureMemory,
	type DisclosureState,
	type DisclosureView,
} from "../timeline/disclosure-machine";

/*
 * React glue for the pure `disclosure-machine`: a disclosure's state lives
 * in the component, is fed what is live on every render, and is kept in the
 * thread's `DisclosureMemory` so a row the transcript remounts (it moves
 * into its turn's fold as the turn settles) comes back as the reader left it. The machine's collapse effect is a timer
 * that exists exactly while `collapseAt` is set. Memory keeps a pending
 * collapse's wall-clock due time, so one that fell due while a row was
 * unmounted lands on remount.
 *
 * Tool rows keep a simpler memory: whether the reader opened each one
 * (`useManualDisclosure`), scoped per transcript row.
 */

const DisclosureMemoryContext = createContext<DisclosureMemory | null>(null);
const ManualOpenMemoryContext = createContext<Map<string, ReadonlyMap<string, boolean>> | null>(
	null,
);

/** The thread's disclosure memory, kept across rows mounting and unmounting. */
export const DisclosureMemoryProvider: FC<PropsWithChildren> = ({ children }) => {
	const [memory] = useState(createDisclosureMemory);
	const [manual] = useState(() => new Map<string, ReadonlyMap<string, boolean>>());
	return (
		<DisclosureMemoryContext.Provider value={memory}>
			<ManualOpenMemoryContext.Provider value={manual}>{children}</ManualOpenMemoryContext.Provider>
		</DisclosureMemoryContext.Provider>
	);
};

const candidateKey = (candidate: DisclosureCandidate | null) =>
	candidate ? `${candidate.start}:${candidate.end}:${candidate.expands ? 1 : 0}` : "";

export interface Disclosure {
	readonly state: DisclosureState;
	readonly view: DisclosureView;
	toggle(open: boolean): void;
}

/**
 * A remembered state as a mounted one: a collapse that fell due while the row
 * was unmounted lands now, and one still pending counts down what remains.
 */
function restore(remembered: DisclosureState, now: number): DisclosureState {
	const state = transitionDisclosure(remembered, { type: "mounted", now }).state;
	return state.collapseAt === null ? state : { ...state, collapseAt: state.collapseAt - now };
}

/** A disclosure driven by `candidate` (what is live in it now), remembered under `id`. */
export function useDisclosure(id: string, candidate: DisclosureCandidate | null): Disclosure {
	const memory = useContext(DisclosureMemoryContext);
	const [state, setState] = useState<DisclosureState>(() => {
		const remembered = memory?.get(id);
		return remembered ? restore(remembered, Date.now()) : createDisclosureState(candidate);
	});
	const key = candidateKey(candidate);
	const [observedKey, setObservedKey] = useState<string | null>(null);
	if (observedKey !== key) {
		setObservedKey(key);
		// While mounted, times are logical: a scheduled collapse is due its delay
		// after it was scheduled, which the timer below counts from then.
		const next = transitionDisclosure(state, { type: "observed", now: 0, candidate }).state;
		if (next !== state) setState(next);
	}
	const { collapseAt } = state;
	const dueAt = useRef<number | null>(null);
	useEffect(() => {
		if (collapseAt === null) return;
		dueAt.current = Date.now() + collapseAt;
		const timer = setTimeout(
			() =>
				setState(
					(current) =>
						transitionDisclosure(current, { type: "collapse.due", now: collapseAt }).state,
				),
			collapseAt,
		);
		return () => clearTimeout(timer);
	}, [collapseAt]);
	// Remembered with the wall-clock time a pending collapse is due, so it
	// still lands on time if the row is unmounted before then.
	useEffect(() => {
		memory?.set(
			id,
			state.collapseAt === null || dueAt.current === null
				? state
				: { ...state, collapseAt: dueAt.current },
		);
	}, [id, memory, state]);
	const toggle = (open: boolean) =>
		setState((current) => transitionDisclosure(current, { type: "toggled", open }).state);
	return { state, view: viewDisclosure(state), toggle };
}

type ManualDisclosureValue = {
	openById: ReadonlyMap<string, boolean>;
	setOpen: (id: string, open: boolean) => void;
};

const ManualDisclosureContext = createContext<ManualDisclosureValue | null>(null);

/** What the reader opened inside one transcript row; `scope` (the row's key) keeps it. */
export const ManualDisclosureProvider: FC<PropsWithChildren<{ scope: string }>> = ({
	scope,
	children,
}) => {
	const memory = useContext(ManualOpenMemoryContext);
	const [openById, setOpenById] = useState<ReadonlyMap<string, boolean>>(
		() => memory?.get(scope) ?? new Map(),
	);
	const setOpen = (id: string, open: boolean) => {
		setOpenById((current) => {
			if (current.get(id) === open) return current;
			const next = new Map(current);
			next.set(id, open);
			return next;
		});
	};
	// Entries are only ever added, so an empty map means nothing was toggled yet.
	useEffect(() => {
		if (openById.size > 0) memory?.set(scope, openById);
	}, [memory, scope, openById]);
	return (
		<ManualDisclosureContext.Provider value={{ openById, setOpen }}>
			{children}
		</ManualDisclosureContext.Provider>
	);
};

export const useManualDisclosure = (
	id: string,
): readonly [boolean | undefined, (open: boolean) => void] => {
	const context = useContext(ManualDisclosureContext);
	const setOpen = (open: boolean) => context?.setOpen(id, open);
	return [context?.openById.get(id), setOpen];
};

/** Whether the reader opened anything inside the enclosing row. */
export const useHasOpenManualDisclosure = (): boolean => {
	const context = useContext(ManualDisclosureContext);
	return context ? [...context.openById.values()].some(Boolean) : false;
};
