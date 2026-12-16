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

	it("opens an AGENTS.md created since the popover read, never replacing it", async () => {
		const server = new FakeKiloServer();
		const host = await renderChat({ server });
		await trigger().click();
		const create = popover().getByTestId("kilo-instructions-create");
		await expect.element(create).toBeVisible();

		server.rules["/projects/app"] = [
			{ name: "AGENTS.md", path: "/projects/app/AGENTS.md", content: "Written by the agent." },
		];
		await create.click();

		await vi.waitFor(() =>
			expect(host.workSessions.calls.openObject).toHaveBeenCalledWith({
				workSessionId: "wses_1",
				ref: { type: FileEntity.id, id: "/projects/app/AGENTS.md" },
			}),
		);
		expect(server.requestsTo("PUT", "/config/rules")).toHaveLength(0);
		expect(server.rules["/projects/app"]![0]!.content).toBe("Written by the agent.");
		await expect.element(trigger()).toHaveTextContent("AGENTS.md");
	});

	it("offers no AGENTS.md where Kilo already loads a CLAUDE.md, which it would shadow", async () => {
		const server = new FakeKiloServer();
		server.rules["/projects/app"] = [
			{ name: "CLAUDE.md", path: "/projects/app/CLAUDE.md", content: "Never touch prod." },
		];
		await renderChat({ server });

		await expect.element(trigger()).toHaveTextContent("CLAUDE.md");
		await trigger().click();
		await expect.element(popover().getByText("CLAUDE.md", { exact: true })).toBeVisible();
		await expect.element(popover().getByTestId("kilo-instructions-create")).not.toBeInTheDocument();
	});

	it("offers no AGENTS.md under a parent folder's CLAUDE.md, which it would shadow", async () => {
		const server = new FakeKiloServer();
		server.rules["/projects/app"] = [
			{ name: "CLAUDE.md", path: "/projects/CLAUDE.md", content: "Never touch prod." },
		];
		await renderChat({ server });

		await trigger().click();
		await expect.element(popover().getByText("/projects/CLAUDE.md", { exact: true })).toBeVisible();
		await expect.element(popover().getByTestId("kilo-instructions-create")).not.toBeInTheDocument();
	});

	it("still offers AGENTS.md when only a parent folder's AGENTS.md is loaded", async () => {
		const server = new FakeKiloServer();
		server.rules["/projects/app"] = [
			{ name: "AGENTS.md", path: "/projects/AGENTS.md", content: "Shared rules." },
		];
		await renderChat({ server });

		await trigger().click();
		await expect.element(popover().getByTestId("kilo-instructions-create")).toBeVisible();
	});

	it("opens a CLAUDE.md that appeared since the popover read instead of shadowing it", async () => {
		const server = new FakeKiloServer();
		const host = await renderChat({ server });
		await trigger().click();
		const create = popover().getByTestId("kilo-instructions-create");
		await expect.element(create).toBeVisible();

		server.rules["/projects/app"] = [
			{ name: "CLAUDE.md", path: "/projects/app/CLAUDE.md", content: "Never touch prod." },
		];
		await create.click();

		await vi.waitFor(() =>
			expect(host.workSessions.calls.openObject).toHaveBeenCalledWith({
				workSessionId: "wses_1",
				ref: { type: FileEntity.id, id: "/projects/app/CLAUDE.md" },
			}),
		);
		expect(server.requestsTo("PUT", "/config/rules")).toHaveLength(0);
	});

	it("says it couldn't read the instructions, and reads them again on Try again", async () => {
		const server = new FakeKiloServer();
		server.rulesFailureStatus = 500;
		await renderChat({ server });

		await expect.element(trigger()).toHaveTextContent("Couldn't read instructions");
		await trigger().click();
		await expect.element(popover().getByTestId("kilo-instructions-error")).toBeVisible();

		server.rulesFailureStatus = undefined;
		server.rules["/projects/app"] = [
			{ name: "AGENTS.md", path: "/projects/app/AGENTS.md", content: "Use tabs." },
		];
		await popover().getByTestId("kilo-instructions-retry").click();

		await expect.element(trigger()).toHaveTextContent("AGENTS.md");
		await expect.element(popover().getByTestId("kilo-instructions-error")).not.toBeInTheDocument();
	});

	it("says it couldn't read the instructions when only the primary folder fails", async () => {
		const server = new FakeKiloServer();
		server.rulesFailingDirectories.add("/projects/app");
		server.rules["/projects/lib"] = [
			{ name: "AGENTS.md", path: "/projects/lib/AGENTS.md", content: "Be terse." },
		];
		await renderChat({ server });

		await expect.element(trigger()).toHaveTextContent("Couldn't read instructions");
		await trigger().click();
		await expect.element(popover().getByTestId("kilo-instructions-create")).not.toBeInTheDocument();
	});

	it("says instructions are unavailable on a Kilo build without config.rules", async () => {
		const server = new FakeKiloServer();
		server.rulesUnavailable = true;
		await renderChat({ server });

		await expect.element(trigger()).toHaveTextContent("Instructions unavailable");
	});
});
