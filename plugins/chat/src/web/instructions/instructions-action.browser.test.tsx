import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { FileEntity } from "@kilo-desktop/plugin-work-sessions/contracts";

import { FakeKiloServer } from "../../test/fake-kilo-server";
import { renderChat } from "../../test/render-chat";
import { AGENTS_MD_STARTER_TEMPLATE } from "./starter-template";

afterEach(() => {
	vi.unstubAllGlobals();
});

const trigger = () => page.getByTestId("kilo-instructions-selector-trigger");
const popover = () => page.getByTestId("kilo-instructions-popover");

describe("the footer's instructions", () => {
	it("says there are none while no folder has an AGENTS.md, and offers to create one", async () => {
		await renderChat();

		await expect.element(trigger()).toHaveTextContent("No instructions");
		await trigger().click();
		await expect.element(popover()).toBeVisible();
		await expect
			.element(popover().getByText("Primary folder · Not created", { exact: true }))
			.toBeVisible();
		await expect.element(popover().getByTestId("kilo-instructions-create")).toBeVisible();
	});

	it("names the primary folder's AGENTS.md and opens it for editing", async () => {
		const server = new FakeKiloServer();
		server.rules["/projects/app"] = [
			{ name: "AGENTS.md", path: "/projects/app/AGENTS.md", content: "Use tabs." },
		];
		const host = await renderChat({ server });

		await expect.element(trigger()).toHaveTextContent("AGENTS.md");
		await trigger().click();
		await expect.element(popover().getByText("Primary folder", { exact: true })).toBeVisible();
		await expect.element(popover().getByTestId("kilo-instructions-create")).not.toBeInTheDocument();

		await popover().getByRole("button", { name: "Edit AGENTS.md" }).click();

		await vi.waitFor(() =>
			expect(host.workSessions.calls.openObject).toHaveBeenCalledWith({
				workSessionId: "wses_1",
				ref: { type: FileEntity.id, id: "/projects/app/AGENTS.md" },
			}),
		);
	});

	it("lists an additional folder's AGENTS.md", async () => {
		const server = new FakeKiloServer();
		server.rules["/projects/lib"] = [
			{ name: "AGENTS.md", path: "/projects/lib/AGENTS.md", content: "Be terse." },
		];
		await renderChat({ server });

		await expect.element(trigger()).toHaveTextContent("AGENTS.md");
		await trigger().click();
		await expect
			.element(popover().getByText("Additional folder · lib", { exact: false }))
			.toBeVisible();
	});

	it("counts the files across folders", async () => {
		const server = new FakeKiloServer();
		server.rules["/projects/app"] = [
			{ name: "AGENTS.md", path: "/projects/app/AGENTS.md", content: "A" },
		];
		server.rules["/projects/lib"] = [
			{ name: "AGENTS.md", path: "/projects/lib/AGENTS.md", content: "B" },
		];
		await renderChat({ server });

		await expect.element(trigger()).toHaveTextContent("2 instruction files");
	});

	it("creates a starter AGENTS.md in the primary folder and opens it", async () => {
		const server = new FakeKiloServer();
		const host = await renderChat({ server });

		await trigger().click();
		await popover().getByTestId("kilo-instructions-create").click();

		await vi.waitFor(() => {
			const writes = server.requestsTo("PUT", "/config/rules");
			expect(writes).toHaveLength(1);
			expect(writes[0]!.directory).toBe("/projects/app");
			expect(writes[0]!.body).toMatchObject({ content: AGENTS_MD_STARTER_TEMPLATE });
		});
		await vi.waitFor(() =>
			expect(host.workSessions.calls.openObject).toHaveBeenCalledWith({
				workSessionId: "wses_1",
				ref: { type: FileEntity.id, id: "/projects/app/AGENTS.md" },
			}),
		);
		await expect.element(trigger()).toHaveTextContent("AGENTS.md");
	});

	it("says instructions are unavailable on a Kilo build without config.rules", async () => {
		const server = new FakeKiloServer();
		server.rulesUnavailable = true;
		await renderChat({ server });

		await expect.element(trigger()).toHaveTextContent("Instructions unavailable");
	});
});
