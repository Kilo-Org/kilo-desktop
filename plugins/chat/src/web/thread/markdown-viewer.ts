import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";

import type { MarkdownMermaidDiagram } from "@kilo-desktop/ui/components/markdown-content";
import { useStableCallback } from "@kilo-desktop/ui/hooks/use-stable";

import {
	useLightboxRegistry,
	type LightboxItemInput,
	type LightboxRegistry,
} from "./lightbox/chat-lightbox";

const DIAGRAM_LABELS: Readonly<Record<string, string>> = {
	flowchart: "Flowchart",
	graph: "Flowchart",
	sequenceDiagram: "Sequence diagram",
	classDiagram: "Class diagram",
	stateDiagram: "State diagram",
	"stateDiagram-v2": "State diagram",
	erDiagram: "ER diagram",
	journey: "User journey",
	gantt: "Gantt chart",
	pie: "Pie chart",
	quadrantChart: "Quadrant chart",
	requirementDiagram: "Requirement diagram",
	gitGraph: "Git graph",
	mindmap: "Mindmap",
	timeline: "Timeline",
	sankey: "Sankey diagram",
	"sankey-beta": "Sankey diagram",
	xychart: "XY chart",
	"xychart-beta": "XY chart",
	block: "Block diagram",
	"block-beta": "Block diagram",
	packet: "Packet diagram",
	"packet-beta": "Packet diagram",
	kanban: "Kanban board",
	architecture: "Architecture diagram",
	"architecture-beta": "Architecture diagram",
};

/** Names the diagram from its type keyword, skipping frontmatter and `%%` comments. */
export function mermaidDiagramLabel(code: string): string {
	let inFrontmatter = false;
	for (const rawLine of code.split("\n")) {
		const line = rawLine.trim();
		if (line === "---") {
			inFrontmatter = !inFrontmatter;
			continue;
		}
		if (inFrontmatter || !line || line.startsWith("%%")) continue;
		const keyword = line.split(/[\s:;{]/u, 1)[0] ?? "";
		if (keyword.startsWith("C4")) return "C4 diagram";
		return DIAGRAM_LABELS[keyword] ?? "Diagram";
	}
	return "Diagram";
}

const DRAWN_DIAGRAMS = '[data-markdown="code-block"][data-code] > [data-markdown="mermaid"]';
const IMAGES = 'img[data-markdown="img"]';

interface Registration {
	readonly key: string;
	/** What was registered, so a changed diagram or swapped image source registers again. */
	readonly identity: string;
	readonly unregister: () => void;
}

/** The viewer item an element of the rendered markdown offers, or null while it offers none. */
function viewerItem(element: HTMLElement): LightboxItemInput | null {
	if (element instanceof HTMLImageElement) {
		// The CSP blocks remote images, so only one that loaded is offered; an
		// image inside a link keeps the link's behavior instead.
		const src = element.getAttribute("src") ?? "";
		if (!src || !element.complete || element.naturalWidth === 0 || element.closest("a")) {
			return null;
		}
		return { kind: "image", src, ...(element.alt ? { alt: element.alt } : {}) };
	}
	const code = element.parentElement?.dataset.code ?? "";
	return { kind: "mermaid", code, label: mermaidDiagramLabel(code) };
}

function identityOf(item: LightboxItemInput): string {
	if (item.kind === "mermaid") return `mermaid:${item.code}`;
	return item.kind === "image" ? `image:${item.src}` : `page:${item.html}`;
}

function markOpenable(element: HTMLElement, openable: boolean) {
	if (!(element instanceof HTMLImageElement)) return;
	if (openable) {
		element.dataset.viewer = "";
		element.setAttribute("role", "button");
		element.tabIndex = 0;
		element.setAttribute("aria-label", `Open ${element.alt || "image"} in viewer`);
	} else if (element.dataset.viewer !== undefined) {
		delete element.dataset.viewer;
		element.removeAttribute("role");
		element.removeAttribute("tabindex");
		element.removeAttribute("aria-label");
	}
}

function openableImage(target: EventTarget | null): Element | null {
	return (target as Element | null)?.closest?.(`${IMAGES}[data-viewer]`) ?? null;
}

/** Opens `element` in the viewer if it is registered; says whether it was. */
function openRegistered(
	registry: LightboxRegistry | null,
	registered: ReadonlyMap<HTMLElement, Registration>,
	element: Element | null,
): boolean {
	const key = element ? registered.get(element as HTMLElement)?.key : undefined;
	if (!key || !registry) return false;
	registry.open(key);
	return true;
}

/**
 * Puts the diagrams and images a reply's markdown draws into the transcript's
 * viewer, so a click on an image, or Expand (or a click) on a diagram, opens
 * it there and ←/→ walks every diagram, image and page of the transcript.
 * Words renders markdown as HTML, so these are found in the rendered
 * container and registered as they appear, load, change or leave. Pass
 * `attach` as the ref of an element around the markdown and route its clicks
 * and key presses through `onClick` / `onKeyDown`; outside a transcript there
 * is no viewer and `openMermaid` is undefined.
 */
export function useMarkdownViewer() {
	const registry = useLightboxRegistry();
	const [container, setContainer] = useState<HTMLElement | null>(null);
	const registrations = useRef(new Map<HTMLElement, Registration>());
	const keyPrefix = useId();

	useEffect(() => {
		if (!registry || !container) return;
		const registered = registrations.current;
		let count = 0;
		const sync = () => {
			const present = new Set<HTMLElement>();
			for (const element of container.querySelectorAll<HTMLElement>(
				`${DRAWN_DIAGRAMS}, ${IMAGES}`,
			)) {
				const input = viewerItem(element);
				markOpenable(element, input !== null);
				if (!input) continue;
				present.add(element);
				const identity = identityOf(input);
				const existing = registered.get(element);
				if (existing?.identity === identity) continue;
				existing?.unregister();
				count += 1;
				const key = `${keyPrefix}-${String(count)}`;
				const item = { ...input, id: key };
				registered.set(element, {
					key,
					identity,
					unregister: registry.register(key, { item, element }),
				});
			}
			for (const [element, registration] of registered) {
				if (present.has(element)) continue;
				registration.unregister();
				registered.delete(element);
			}
		};
		sync();
		const observer = new MutationObserver(sync);
		observer.observe(container, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ["src"],
		});
		// `load` and `error` don't bubble, but they do reach a capturing listener.
		container.addEventListener("load", sync, true);
		container.addEventListener("error", sync, true);
		return () => {
			observer.disconnect();
			container.removeEventListener("load", sync, true);
			container.removeEventListener("error", sync, true);
			for (const registration of registered.values()) registration.unregister();
			registered.clear();
		};
	}, [registry, container, keyPrefix]);

	const openMermaid = useStableCallback(({ element }: MarkdownMermaidDiagram) => {
		openRegistered(registry, registrations.current, element);
	});
	const onClick = useStableCallback((event: MouseEvent<HTMLElement>) => {
		if (event.defaultPrevented) return;
		if (openRegistered(registry, registrations.current, openableImage(event.target))) {
			event.preventDefault();
		}
	});
	const onKeyDown = useStableCallback((event: KeyboardEvent<HTMLElement>) => {
		if (event.key !== "Enter" && event.key !== " ") return;
		if (openRegistered(registry, registrations.current, openableImage(event.target))) {
			event.preventDefault();
		}
	});
	return {
		attach: setContainer,
		openMermaid: registry ? openMermaid : undefined,
		onClick,
		onKeyDown,
	};
}
