import { cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import {
	createLayout,
	findPaneGroup,
	movePaneToGroup,
	type PaneLayout,
} from "@kilo-desktop/pane-layout";

import { paneFocusTarget } from "../../contracts";
import { PaneCanvas } from "./PaneCanvas";

afterEach(cleanup);

function tabbedLayout(): PaneLayout {
	const layout = createLayout(
		[
			{ id: "agent", kind: "agent", title: "Chat" },
			{ id: "shell", kind: "tool", title: "Shell" },
			{ id: "embed", kind: "tool", title: "Embed" },
			{ id: "plain", kind: "document", title: "Plain" },
		],
		"agent",
	);
	const groupId = findPaneGroup(layout, "agent")!.id;
	return ["shell", "embed", "plain"].reduce(
		(next, paneId) => movePaneToGroup(next, paneId, groupId),
		{ ...layout, activePaneId: "agent" },
	);
}

function Harness() {
	const [layout, setLayout] = useState(tabbedLayout);
	const shown = (paneId: string) => findPaneGroup(layout, paneId)?.activePaneId === paneId;
	return (
		<div style={{ display: "flex", width: 1000, height: 400 }}>
			<PaneCanvas
				layout={layout}
				arrangement="tiles"
				kinds={[]}
				onLayoutChange={setLayout}
				onSelectPane={vi.fn()}
				onLaunch={vi.fn()}
				renderPane={(id) => {
					switch (id) {
						case "agent":
							return <textarea aria-label="Chat editor" {...paneFocusTarget} />;
						// Mounts its target only once shown, like a pane kind without keepAlive.
						case "shell":
							return shown("shell") ? <input aria-label="Shell" {...paneFocusTarget} /> : null;
						case "embed":
							return <iframe title="Embed" srcDoc="<p>embedded</p>" {...paneFocusTarget} />;
						default:
							return <button type="button">Plain action</button>;
					}
				}}
			/>
		</div>
	);
}

it("moves keyboard focus into the pane whose tab the person selects", async () => {
	render(<Harness />);

	await page.getByTestId("chat-pane-tab-shell").click();
	await expect.element(page.getByRole("textbox", { name: "Shell" })).toHaveFocus();

	await page.getByTestId("chat-pane-tab-agent").click();
	await expect.element(page.getByRole("textbox", { name: "Chat editor" })).toHaveFocus();

	await page.getByTestId("chat-pane-tab-embed").click();
	await expect.element(page.getByTitle("Embed")).toHaveFocus();
});

it("leaves focus on the tab when the pane marks no focus target", async () => {
	render(<Harness />);

	await page.getByTestId("chat-pane-tab-plain").click();
	await expect.element(page.getByTestId("chat-pane-content-plain")).toBeVisible();
	await expect.element(page.getByTestId("chat-pane-tab-plain")).toHaveFocus();
});
