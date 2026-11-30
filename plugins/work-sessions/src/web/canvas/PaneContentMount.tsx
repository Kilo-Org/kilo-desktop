import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

type SavedScroll = { top: number; left: number };

type ContentHost = {
	readonly element: HTMLDivElement;
	readonly onTargetReady: () => void;
	readonly restoreScrolls: () => void;
};

export type PaneContentMountRegistry = {
	/** The hidden element that holds hosts between targets; a callback ref. */
	readonly setParking: (element: HTMLDivElement | null) => void;
	readonly attachTarget: (paneId: string, target: HTMLDivElement) => void;
	readonly parkDescendants: (root: HTMLDivElement) => void;
	readonly parkPanes: (paneIds: Iterable<string>) => void;
	/** Moves the host into its pane's target, if one is connected, and reports it ready. */
	readonly registerHost: (paneId: string, host: ContentHost) => void;
	readonly restoreParked: () => void;
	readonly unregisterHost: (paneId: string, host: HTMLDivElement) => void;
};

function moveConnectedHost(host: HTMLDivElement, destination: HTMLDivElement) {
	if (host.parentElement === destination || !destination.isConnected) return;
	if (host.isConnected) destination.moveBefore(host, null);
	else destination.append(host);
}

// Pane content has a longer lifetime than its current group or column. Targets may
// be replaced by a layout move, so the registry parks each connected portal host
// before its old target is removed and transfers it into the next target without
// resetting iframe documents or React state.
export function createPaneContentMountRegistry(): PaneContentMountRegistry {
	let parkingElement: HTMLDivElement | null = null;
	const hosts = new Map<string, ContentHost>();
	const targets = new Map<string, HTMLDivElement>();
	const parked = new Set<string>();

	const parkPane = (paneId: string, parking: HTMLDivElement) => {
		const host = hosts.get(paneId)?.element;
		if (!host) return;
		moveConnectedHost(host, parking);
		parked.add(paneId);
	};

	const connectHostToTarget = (paneId: string, host: ContentHost, target: HTMLDivElement) => {
		if (!target.isConnected) return;
		moveConnectedHost(host.element, target);
		parked.delete(paneId);
		host.restoreScrolls();
		host.onTargetReady();
	};

	return {
		setParking(element) {
			parkingElement = element;
		},
		attachTarget(paneId, target) {
			targets.set(paneId, target);
			const host = hosts.get(paneId);
			if (!host) return;
			connectHostToTarget(paneId, host, target);
		},
		parkPanes(paneIds) {
			const parking = parkingElement;
			if (!parking) return;
			for (const paneId of paneIds) parkPane(paneId, parking);
		},
		parkDescendants(root) {
			const parking = parkingElement;
			if (!parking) return;
			for (const [paneId, host] of hosts) {
				if (root.contains(host.element)) parkPane(paneId, parking);
			}
		},
		registerHost(paneId, host) {
			hosts.set(paneId, host);
			const target = targets.get(paneId);
			if (!target) return;
			connectHostToTarget(paneId, host, target);
		},
		restoreParked() {
			for (const [paneId, host] of hosts) {
				if (!parked.has(paneId) && host.element.isConnected) continue;
				const target = targets.get(paneId);
				if (!target) continue;
				connectHostToTarget(paneId, host, target);
			}
		},
		unregisterHost(paneId, host) {
			if (hosts.get(paneId)?.element === host) {
				hosts.delete(paneId);
				parked.delete(paneId);
			}
			host.remove();
		},
	};
}

export function PaneContentMount({
	paneId,
	registry,
	children,
}: {
	paneId: string;
	registry: PaneContentMountRegistry;
	children: ReactNode;
}) {
	const [ready, setReady] = useState(false);
	const [savedScrolls] = useState(() => new Map<HTMLElement, SavedScroll>());
	const [host] = useState(() => {
		const element = document.createElement("div");
		element.style.display = "contents";
		return element;
	});

	useLayoutEffect(() => {
		const recordScroll = (event: Event) => {
			const target = event.target;
			if (!(target instanceof HTMLElement)) return;
			if (target.clientHeight === 0 && target.clientWidth === 0) return;
			savedScrolls.set(target, { top: target.scrollTop, left: target.scrollLeft });
		};
		const restoreScrolls = () => {
			for (const [element, pos] of savedScrolls) {
				if (!element.isConnected) {
					savedScrolls.delete(element);
					continue;
				}
				if (element.clientHeight === 0 && element.clientWidth === 0) continue;
				if (element.scrollTop === 0 && pos.top > 0) element.scrollTop = pos.top;
				if (element.scrollLeft === 0 && pos.left > 0) element.scrollLeft = pos.left;
			}
		};
		host.addEventListener("scroll", recordScroll, { capture: true, passive: true });
		registry.registerHost(paneId, {
			element: host,
			onTargetReady: () => setReady(true),
			restoreScrolls,
		});
		return () => {
			host.removeEventListener("scroll", recordScroll, { capture: true });
			registry.unregisterHost(paneId, host);
		};
	}, [host, paneId, registry, savedScrolls]);

	return ready ? createPortal(children, host) : null;
}

export function PaneContentTarget({
	paneId,
	registry,
}: {
	paneId: string;
	registry: PaneContentMountRegistry;
}) {
	const targetRef = useRef<HTMLDivElement>(null);

	useLayoutEffect(() => {
		const target = targetRef.current;
		if (target) registry.attachTarget(paneId, target);
	});

	return <div ref={targetRef} className="contents" />;
}
