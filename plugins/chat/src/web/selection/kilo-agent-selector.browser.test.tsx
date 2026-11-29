import { cleanup } from "@testing-library/react";
import { BotIcon, HammerIcon } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { definePlugin } from "@kilo-desktop/kernel";

import { AutoApprove } from "../../contracts";
import { activateAutoApprove } from "../../main/auto-approve";
import { renderInKernel, SIGNED_IN } from "../../test/kernel-harness";
import { ComposerActionView } from "../composer/composer-actions";
import { ChatAgentSelectionProvider } from "./ChatAgentSelectionContext";
import type { KiloAgentCatalog } from "./agent-catalog";
import { agentAction } from "./kilo-agent-selector";

const CONTEXT = {
	workSessionId: "wses_1",
	chatId: null,
	directory: null,
	workspaceId: null,
	workspaceFolders: [],
};

const KiloAgentSelector = () => (
	<ComposerActionView id="agent" title="Agent" implementation={agentAction} context={CONTEXT} />
);

afterEach(() => {
	cleanup();
});

describe("KiloAgentSelector", () => {
	it("keeps the optimistic popover interactive while the catalog loads behind the scenes", async () => {
		const setAgent = vi.fn();
		const { screen } = await renderInKernel(
			<ChatAgentSelectionProvider
				value={{
					agent: "code",
					setAgent,
					catalog: undefined,
					isCatalogPending: true,
					isCatalogError: false,
				}}
			>
				<KiloAgentSelector />
			</ChatAgentSelectionProvider>,
			{ core: { account: SIGNED_IN } },
		);
		const trigger = screen.getByTestId("kilo-agent-selector-trigger");

		await expect.element(trigger).toBeVisible();
		await expect.element(trigger).toHaveAttribute("aria-busy", "true");
		await expect.element(trigger).toBeEnabled();
		await expect.element(trigger).toHaveTextContent("Code");

		await trigger.click();
		await expect.element(screen.getByTestId("kilo-agent-selector-content")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-agent-selector-item-plan")).toBeVisible();

		await screen.getByTestId("kilo-agent-selector-item-plan").click();
		expect(setAgent).toHaveBeenCalled();
		expect(setAgent.mock.calls[0]?.[0]).toBe("plan");
		await expect.element(screen.getByTestId("kilo-agent-selector-content")).not.toBeInTheDocument();
	});

	it("renders a custom agent in the popover and selects it on click", async () => {
		const setAgent = vi.fn();
		const catalogWithCustom: KiloAgentCatalog = {
			agents: [
				{ name: "code", displayName: "Code", icon: HammerIcon },
				{
					name: "docs-writer",
					displayName: "Docs Writer",
					description: "Draft and refine documentation",
					icon: BotIcon,
					color: "#8b5cf6",
				},
			],
		};
		const { screen } = await renderInKernel(
			<ChatAgentSelectionProvider
				value={{
					agent: "code",
					setAgent,
					catalog: catalogWithCustom,
					isCatalogPending: false,
					isCatalogError: false,
				}}
			>
				<KiloAgentSelector />
			</ChatAgentSelectionProvider>,
			{ core: { account: SIGNED_IN } },
		);
		const trigger = screen.getByTestId("kilo-agent-selector-trigger");

		await trigger.click();
		await expect.element(screen.getByTestId("kilo-agent-selector-content")).toBeVisible();

		const customItem = screen.getByTestId("kilo-agent-selector-item-docs-writer");
		await expect.element(customItem).toBeVisible();
		await expect.element(customItem.getByText("Docs Writer")).toBeVisible();
		await expect.element(customItem.getByText("Draft and refine documentation")).toBeVisible();

		await customItem.click();
		expect(setAgent).toHaveBeenCalled();
		expect(setAgent.mock.calls[0]?.[0]).toBe("docs-writer");
		await expect.element(screen.getByTestId("kilo-agent-selector-content")).not.toBeInTheDocument();
	});

	it("toggles approval mode inline from the capsule and from the agent popover dock", async () => {
		const host = await renderInKernel(
			<ChatAgentSelectionProvider
				value={{
					agent: "code",
					setAgent: () => undefined,
					catalog: undefined,
					isCatalogPending: true,
					isCatalogError: false,
				}}
			>
				<KiloAgentSelector />
			</ChatAgentSelectionProvider>,
			{
				core: { account: SIGNED_IN },
				chatMain: definePlugin({ activate: (sdk) => activateAutoApprove(sdk) }),
			},
		);

		await vi.waitFor(() =>
			expect(host.renderer.sdkFor("kilo.chat").domainObjects.get(AutoApprove)).not.toBeNull(),
		);
		const autoApprove = host.renderer.sdkFor("kilo.chat").domainObjects.get(AutoApprove)!;

		const approvalTrigger = host.screen.getByTestId("kilo-approval-selector-trigger");
		await expect.element(approvalTrigger).toHaveTextContent("Manual");
		await approvalTrigger.click();
		await expect.poll(() => autoApprove.getState().mode).toBe("auto");
		await expect.element(approvalTrigger).toHaveTextContent("Auto");

		await host.screen.getByTestId("kilo-agent-selector-trigger").click();
		await expect.element(host.screen.getByTestId("kilo-approval-selector-content")).toBeVisible();
		await host.screen.getByTestId("kilo-approval-selector-item-manual").click();
		await expect.poll(() => autoApprove.getState().mode).toBe("manual");
		await expect.element(approvalTrigger).toHaveTextContent("Manual");
	});
});
