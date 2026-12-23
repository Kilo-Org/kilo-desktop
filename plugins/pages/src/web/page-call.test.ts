import { describe, expect, it } from "vitest";

import type { ToolCallProps } from "@kilo-desktop/plugin-chat/contracts";

import { parsePagesToolCall } from "./page-call";

function call(toolName: string, overrides: Partial<ToolCallProps> = {}): ToolCallProps {
	return {
		toolCallId: "call-1",
		toolName,
		args: {},
		argsText: "{}",
		status: { type: "complete" },
		...overrides,
	};
}

describe("parsePagesToolCall", () => {
	it("extracts title, external url, server alias, and learned entry from read_page", () => {
		const parsed = parsePagesToolCall(
			call("pagesdev_read_page", {
				args: { page_id: "557afb58-aaca-43d6-902b-f342e3dd4eef", comments: "open" },
				result: JSON.stringify({
					page_id: "557afb58-aaca-43d6-902b-f342e3dd4eef",
					project_id: "prj_68e303cb-0567-490e-bebc-cd9be0a98682",
					title: "Focus · Sunday, December 13, 2026",
					revision: "r5",
					url: "https://pages-dev.kiloapps.io/p/557afb58-aaca-43d6-902b-f342e3dd4eef/Focus",
				}),
			}),
		);

		expect(parsed).toEqual({
			server: "pagesdev",
			localTool: "read_page",
			liveVerb: "Reading",
			doneVerb: "Read",
			targetId: "557afb58-aaca-43d6-902b-f342e3dd4eef",
			targetKind: "page",
			title: "Focus · Sunday, December 13, 2026",
			url: "https://pages-dev.kiloapps.io/p/557afb58-aaca-43d6-902b-f342e3dd4eef/Focus",
			detail: undefined,
			errorMessage: undefined,
			learned: [
				{
					id: "557afb58-aaca-43d6-902b-f342e3dd4eef",
					title: "Focus · Sunday, December 13, 2026",
					url: "https://pages-dev.kiloapps.io/p/557afb58-aaca-43d6-902b-f342e3dd4eef/Focus",
				},
			],
		});
	});

	it("handles edit_page without title in output, capturing url, op count, and set_title ops", () => {
		const plain = parsePagesToolCall(
			call("pages_edit_page", {
				args: {
					page_id: "334f22a8-17ed-4f49-b336-dfe18743f7e2",
					operations: [{ op: "insert_markdown" }, { op: "replace_match" }],
				},
				result: JSON.stringify({
					page_id: "334f22a8-17ed-4f49-b336-dfe18743f7e2",
					revision: "r2",
					url: "https://draft.quill.pub/p/334f22a8-17ed-4f49-b336-dfe18743f7e2",
				}),
			}),
		);

		expect(plain).toMatchObject({
			server: "pages",
			localTool: "edit_page",
			liveVerb: "Editing",
			doneVerb: "Edited",
			targetId: "334f22a8-17ed-4f49-b336-dfe18743f7e2",
			targetKind: "page",
			title: undefined,
			url: "https://draft.quill.pub/p/334f22a8-17ed-4f49-b336-dfe18743f7e2",
			detail: "2 edits",
		});

		const renamed = parsePagesToolCall(
			call("pages_edit_page", {
				args: {
					page_id: "334f22a8-17ed-4f49-b336-dfe18743f7e2",
					operations: [{ op: "set_title", title: "Renamed Roadmap" }],
				},
				result: JSON.stringify({
					page_id: "334f22a8-17ed-4f49-b336-dfe18743f7e2",
					revision: "r3",
					url: "https://draft.quill.pub/p/334f22a8-17ed-4f49-b336-dfe18743f7e2",
				}),
			}),
		);

		expect(renamed?.title).toBe("Renamed Roadmap");
		expect(renamed?.learned).toEqual([
			{
				id: "334f22a8-17ed-4f49-b336-dfe18743f7e2",
				title: "Renamed Roadmap",
				url: "https://draft.quill.pub/p/334f22a8-17ed-4f49-b336-dfe18743f7e2",
			},
		]);
	});

	it("handles read_page and edit_page targeting a project_id", () => {
		const parsed = parsePagesToolCall(
			call("pages_read_page", {
				args: { project_id: "prj_ba9de00b-3a31-4252-8b13-d0d276ccee27" },
				result: JSON.stringify({
					project_id: "prj_ba9de00b-3a31-4252-8b13-d0d276ccee27",
					title: "Reading Lab",
					url: "https://draft.quill.pub/project/prj_ba9de00b-3a31-4252-8b13-d0d276ccee27/Reading-Lab",
				}),
			}),
		);

		expect(parsed).toMatchObject({
			targetId: "prj_ba9de00b-3a31-4252-8b13-d0d276ccee27",
			targetKind: "project",
			title: "Reading Lab",
			url: "https://draft.quill.pub/project/prj_ba9de00b-3a31-4252-8b13-d0d276ccee27/Reading-Lab",
		});
	});

	it("unwraps MCP content-array results and handles create_page while running", () => {
		const running = parsePagesToolCall(
			call("pages_create_page", {
				args: { title: "New Design Doc", nonce: "n-1" },
				status: { type: "running" },
			}),
		);
		expect(running).toMatchObject({
			liveVerb: "Creating",
			doneVerb: "Created",
			title: "New Design Doc",
			url: undefined,
		});

		const wrapped = parsePagesToolCall(
			call("pages_create_page", {
				args: { title: "New Design Doc", nonce: "n-1" },
				result: {
					content: [
						{
							type: "text",
							text: JSON.stringify({
								page_id: "page-1",
								title: "New Design Doc",
								url: "https://draft.quill.pub/p/page-1/New-Design-Doc",
							}),
						},
					],
				},
			}),
		);
		expect(wrapped?.url).toBe("https://draft.quill.pub/p/page-1/New-Design-Doc");
		expect(wrapped?.targetId).toBe("page-1");
	});

	it("learns all page and project titles from list_pages, search_pages, and list_projects", () => {
		const listed = parsePagesToolCall(
			call("pages_list_pages", {
				args: { query: "Credential" },
				result: JSON.stringify({
					pages: [
						{
							page_id: "p-1",
							title: "Credential sweep",
							url: "https://draft.quill.pub/p/p-1/Credential-sweep",
						},
					],
				}),
			}),
		);
		expect(listed).toMatchObject({
			doneVerb: "Listed pages",
			targetKind: "collection",
			detail: '"Credential" · 1 page',
			learned: [
				{
					id: "p-1",
					title: "Credential sweep",
					url: "https://draft.quill.pub/p/p-1/Credential-sweep",
				},
			],
		});

		const searched = parsePagesToolCall(
			call("pages_search_pages", {
				args: { query: "inkling" },
				result: JSON.stringify({
					results: [
						{ page_id: "p-2", title: "Plot thoughts", url: "https://draft.quill.pub/p/p-2" },
						{ page_id: "p-3", title: "Open questions", url: "https://draft.quill.pub/p/p-3" },
					],
				}),
			}),
		);
		expect(searched?.detail).toBe('"inkling" · 2 pages');
		expect(searched?.learned).toHaveLength(2);

		const projects = parsePagesToolCall(
			call("localpages_list_projects", {
				result: JSON.stringify({
					projects: [
						{
							project_id: "prj_1",
							title: "Research",
							url: "https://draft.quill.pub/project/prj_1",
						},
					],
				}),
			}),
		);
		expect(projects).toMatchObject({
			server: "localpages",
			doneVerb: "Listed projects",
			targetKind: "collection",
			detail: "1 project",
			learned: [{ id: "prj_1", title: "Research", url: "https://draft.quill.pub/project/prj_1" }],
		});
	});

	it("rejects non-http(s) URLs and lookalike non-Pages MCP servers", () => {
		const unsafe = parsePagesToolCall(
			call("pages_read_page", {
				args: { page_id: "p-1" },
				result: JSON.stringify({
					page_id: "p-1",
					revision: "r1",
					title: "Safe Title",
					url: "javascript:alert(1)",
				}),
			}),
		);
		expect(unsafe?.url).toBeUndefined();
		expect(unsafe?.title).toBe("Safe Title");

		// GitLab / Linear / Notion lookalikes must return null and fall back to <Original />.
		expect(
			parsePagesToolCall(
				call("gitlab_list_projects", {
					result: JSON.stringify({
						projects: [
							{ project_id: "123", name: "kilo-desktop", web_url: "https://gitlab.com/a/b" },
						],
					}),
				}),
			),
		).toBeNull();

		expect(
			parsePagesToolCall(
				call("gitlab_list_projects", {
					result: JSON.stringify({ projects: [] }),
				}),
			),
		).toBeNull();

		expect(
			parsePagesToolCall(
				call("notion_read_page", {
					args: { page_id: "abc" },
					result: JSON.stringify({ page_id: "abc", title: "Meeting Notes" }),
				}),
			),
		).toBeNull();

		expect(
			parsePagesToolCall(
				call("linear_delete_project", {
					args: { project_id: "lin-42" },
					result: JSON.stringify({ project_id: "lin-42", title: "Q4" }),
				}),
			),
		).toBeNull();

		// Generic in-flight calls on unrelated MCP servers must not be claimed.
		expect(
			parsePagesToolCall(
				call("notion_read_page", {
					args: { page_id: "abc", parent_id: "root" },
					status: { type: "running" },
				}),
			),
		).toBeNull();

		// Completed non-error call with plain-text non-JSON output cannot be verified as Pages.
		expect(
			parsePagesToolCall(
				call("pages_read_page", {
					args: { page_id: "p-1" },
					result: "plain text output",
					status: { type: "complete" },
				}),
			),
		).toBeNull();
	});

	it("extracts error messages from failing Pages calls", () => {
		const plainError = parsePagesToolCall(
			call("pages_edit_page", {
				args: { page_id: "p-1", revision: "r4", operations: [{ op: "replace_match" }] },
				isError: true,
				result: "revision conflict: page is now at r5",
				status: { type: "complete" },
			}),
		);
		expect(plainError).toMatchObject({
			doneVerb: "Edited",
			targetId: "p-1",
			errorMessage: "revision conflict: page is now at r5",
		});

		const jsonError = parsePagesToolCall(
			call("quill_edit_page", {
				args: { page_id: "p-1", revision: "r4", operations: [{ op: "replace_match" }] },
				isError: true,
				result: JSON.stringify({ error: "match_text not found" }),
				status: { type: "incomplete", reason: "error" },
			}),
		);
		expect(jsonError?.errorMessage).toBe("match_text not found");

		const nestedError = parsePagesToolCall(
			call("quill_manage_page_comment", {
				args: { action: "add", project_id: "prj_123" },
				isError: true,
				result: JSON.stringify({ error: { message: "comment rejected" } }),
				status: { type: "complete" },
			}),
		);
		expect(nestedError?.errorMessage).toBe("comment rejected");

		const statusError = parsePagesToolCall(
			call("quill_read_page_changes", {
				args: { page_id: "p-1", since_comment_revision: "c3" },
				status: { type: "incomplete", reason: "error", error: "network timeout" },
			}),
		);
		expect(statusError?.errorMessage).toBe("network timeout");

		const sourceArg = parsePagesToolCall(
			call("quill_read_asset", {
				args: { page_id: "p-1", source_id: "s1", source_revision: "s2" },
				status: { type: "running" },
			}),
		);
		expect(sourceArg).toMatchObject({ liveVerb: "Reading asset on", detail: "s1" });

		const emptyWithCursor = parsePagesToolCall(
			call("quill_list_pages", {
				result: JSON.stringify({ pages: [], next_cursor: null }),
			}),
		);
		expect(emptyWithCursor).toMatchObject({ doneVerb: "Listed pages", detail: "0 pages" });

		// Running or failing calls must not push unapplied args titles into learned.
		const failedRename = parsePagesToolCall(
			call("pages_edit_page", {
				args: {
					page_id: "p-1",
					revision: "r4",
					operations: [{ op: "set_title", title: "Unapplied Title" }],
				},
				isError: true,
				result: "revision conflict",
				status: { type: "complete" },
			}),
		);
		expect(failedRename?.learned).toEqual([]);

		const runningCreate = parsePagesToolCall(
			call("pages_create_page", {
				args: { title: "In-Flight Draft", nonce: "n-2" },
				status: { type: "running" },
			}),
		);
		expect(runningCreate?.learned).toEqual([]);
	});

	it("formats verbs and details for changes, comments, assets, access, and lifecycle tools", () => {
		expect(
			parsePagesToolCall(
				call("pages_read_page", {
					args: { page_id: "p-1", section: "Overview" },
					result: JSON.stringify({
						page_id: "p-1",
						title: "Spec",
						url: "https://draft.quill.pub/p/p-1",
					}),
				}),
			)?.detail,
		).toBe("#Overview");

		expect(
			parsePagesToolCall(
				call("pages_read_page", {
					args: { page_id: "p-1", include_content: false },
					result: JSON.stringify({
						page_id: "p-1",
						title: "Spec",
						url: "https://draft.quill.pub/p/p-1",
					}),
				}),
			)?.detail,
		).toBe("outline");

		expect(
			parsePagesToolCall(
				call("pages_read_page_changes", {
					args: { page_id: "p-1" },
					result: JSON.stringify({
						page_id: "p-1",
						changes: [],
						url: "https://draft.quill.pub/p/p-1",
					}),
				}),
			),
		).toMatchObject({ doneVerb: "Checked changes on", detail: "no changes" });

		expect(
			parsePagesToolCall(
				call("pages_list_page_comments", {
					result: JSON.stringify({ threads: [{ id: "t1" }, { id: "t2" }], cursor: 2 }),
				}),
			),
		).toMatchObject({
			doneVerb: "Checked comment queue",
			targetKind: "collection",
			detail: "2 threads",
		});

		expect(
			parsePagesToolCall(
				call("pages_list_page_comments", {
					args: { page_id: "p-1" },
					result: JSON.stringify({
						page_id: "p-1",
						title: "Spec",
						comments: [{ id: "c1", node_id: "12@abc123" }],
						url: "https://draft.quill.pub/p/p-1",
					}),
				}),
			),
		).toMatchObject({ doneVerb: "Read comments on", title: "Spec", detail: "1 thread" });

		expect(
			parsePagesToolCall(
				call("pages_manage_page_comment", {
					args: { action: "resolve", page_id: "p-1" },
					result: JSON.stringify({ page_id: "p-1", url: "https://draft.quill.pub/p/p-1" }),
				}),
			)?.doneVerb,
		).toBe("Resolved comments on");

		expect(
			parsePagesToolCall(
				call("pages_read_asset", {
					args: { page_id: "p-1", source_id: "bench-csv" },
					result: JSON.stringify({
						page_id: "p-1",
						source_id: "bench-csv",
						url: "https://draft.quill.pub/p/p-1",
					}),
				}),
			),
		).toMatchObject({ doneVerb: "Read asset on", detail: "bench-csv" });

		expect(
			parsePagesToolCall(
				call("pages_create_page_asset_upload", {
					args: { page_id: "p-1", source: { source_id: "s1", name: "Trials Parquet" } },
					result: JSON.stringify({
						page_id: "p-1",
						upload_url: "https://draft.quill.pub/api/pages/p-1/assets",
					}),
				}),
			),
		).toMatchObject({ doneVerb: "Uploaded asset to", detail: "Trials Parquet" });

		expect(
			parsePagesToolCall(
				call("pages_move_page", {
					args: { page_id: "p-1" },
					result: JSON.stringify({ page_id: "p-1", url: "https://draft.quill.pub/p/p-1" }),
				}),
			)?.doneVerb,
		).toBe("Moved");

		expect(
			parsePagesToolCall(
				call("pages_restore_page", {
					args: { page_id: "p-1" },
					result: JSON.stringify({
						page_id: "p-1",
						title: "Back",
						url: "https://draft.quill.pub/p/p-1",
					}),
				}),
			)?.doneVerb,
		).toBe("Restored");

		expect(
			parsePagesToolCall(
				call("pages_purge_page", {
					args: { action: "preview", page_id: "p-1" },
					result: JSON.stringify({ page_id: "p-1", preview_token: "tok-1" }),
				}),
			)?.doneVerb,
		).toBe("Previewed purge of");

		expect(
			parsePagesToolCall(
				call("pages_get_access", {
					args: { page_id: "p-1" },
					result: JSON.stringify({ page_id: "p-1", url: "https://draft.quill.pub/p/p-1" }),
				}),
			)?.doneVerb,
		).toBe("Checked access on");

		expect(
			parsePagesToolCall(
				call("pages_manage_access", {
					args: { page_id: "p-1" },
					result: JSON.stringify({ page_id: "p-1", url: "https://draft.quill.pub/p/p-1" }),
				}),
			)?.doneVerb,
		).toBe("Updated access on");

		expect(
			parsePagesToolCall(
				call("pages_list_projects", {
					args: { project_id: "prj_1" },
					result: JSON.stringify({
						project_id: "prj_1",
						title: "Lab",
						url: "https://draft.quill.pub/project/prj_1",
					}),
				}),
			),
		).toMatchObject({ doneVerb: "Read project", targetKind: "project", title: "Lab" });

		expect(
			parsePagesToolCall(
				call("pages_delete_project", {
					args: { project_id: "prj_1", action: "confirm" },
					result: JSON.stringify({ project_id: "prj_1", title: "Old Lab" }),
				}),
			),
		).toMatchObject({ doneVerb: "Deleted project", targetKind: "project", title: "Old Lab" });
	});
});
