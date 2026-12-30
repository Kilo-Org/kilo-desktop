import { CircleAlertIcon, PuzzleIcon } from "lucide-react";
import { memo } from "react";

import { RenderContribution } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@kilo-desktop/ui/components/empty";

import type {
	Pane,
	PaneImplementation,
	PaneProps,
	PaneReading,
	WorkSession,
} from "../../contracts";
import { implementationOf, type PaneKinds } from "../shared/pane-kinds";

const selectComponent = (implementation: PaneImplementation) => implementation.component;

function UnavailablePane({ title }: { readonly title: string }) {
	return (
		<Empty data-qa-id="pane-unavailable">
			<EmptyHeader>
				<EmptyMedia variant="icon">
					<PuzzleIcon />
				</EmptyMedia>
				<EmptyTitle>{title} isn't available</EmptyTitle>
				<EmptyDescription>
					The plugin that provides this pane isn't installed, or didn't load.
				</EmptyDescription>
			</EmptyHeader>
		</Empty>
	);
}

function CrashedPane({ title, onRetry }: { readonly title: string; readonly onRetry: () => void }) {
	return (
		<Empty data-qa-id="pane-crashed">
			<EmptyHeader>
				<EmptyMedia variant="icon">
					<CircleAlertIcon />
				</EmptyMedia>
				<EmptyTitle>{title} stopped working</EmptyTitle>
				<EmptyDescription>
					Something went wrong while showing this pane. Work running in it isn't affected.
				</EmptyDescription>
			</EmptyHeader>
			<EmptyContent>
				<Button size="sm" variant="outline" onClick={onRetry}>
					Retry
				</Button>
			</EmptyContent>
		</Empty>
	);
}

/**
 * A pane's content from its kind's component, or why it can't be shown.
 * Memoized: the canvas re-renders on every layout change (each frame of a
 * splitter drag), and a pane's content (a transcript, a terminal) needn't.
 */
export const PaneView = memo(function PaneView({
	workSession,
	pane,
	kinds,
	directory,
	visible,
	reading,
}: {
	readonly workSession: WorkSession;
	readonly pane: Pane;
	readonly kinds: PaneKinds;
	readonly directory: string | null;
	readonly visible: boolean;
	readonly reading?: PaneReading | undefined;
}) {
	const kind = kinds.byKey.get(pane.kind);
	if (!kind || !implementationOf(kind)) return <UnavailablePane title={pane.title} />;
	if (!visible && !kind.metadata.keepAlive) return null;
	const props: PaneProps = {
		workSessionId: workSession.id,
		pane,
		workspaceId: workSession.workspaceId,
		directory,
		visible,
		...(reading ? { reading } : {}),
	};
	return (
		<RenderContribution
			key={`${workSession.id}:${pane.id}`}
			contribution={kind}
			props={props}
			select={selectComponent}
			fallback={(retry) => <CrashedPane title={pane.title} onRetry={retry} />}
		/>
	);
});
