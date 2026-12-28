# Chat and agent tools

**kilo.core** (data, main process) owns the Kilo server, its chats, models
and desktop tools; contracts: `@kilo-desktop/plugin-core/contracts`.
**kilo.chat** draws them: the chat pane (transcript, composer, tool calls,
permission and question cards); contracts:
`@kilo-desktop/plugin-chat/contracts`. Both may be absent — declare their
points `optional` in `requires`. Every point with its contributors is listed
in the [schema](./schema.md#extension-points).

## Desktop tools (`kilo.core/tool`)

A tool is a contribution whose implementation runs in **main**. Kilo chats
can call it; with `external: true`, paired external AI apps can too.

```jsonc
// plugin.json
"requires": { "kilo.core/tool": "optional" },
"contributes": {
	"extensions": {
		"kilo.core/tool": [{ "id": "greet", "title": "Say hello" }]
	}
}
```

```ts
// src/main/index.ts
import { defineTool, Tool } from "@kilo-desktop/plugin-core/contracts";

sdk.extensions.implement(
	Tool,
	"greet",
	defineTool({
		description: "Greet someone by name and return the greeting.", // what the model reads
		input: z.object({ name: z.string().min(1).describe("Who to greet.") }),
		run: async ({ name }, context) => {
			if (!context.chatId) throw new Error("Call this from a Kilo chat.");
			return { greeting: await greetings.greet(name) };
		},
	}),
);
```

- Tool ids are snake_case `<verb>[_<object>]` (`open_file`). Kilo sees a
  tool as `desktop_<plugin>_<id>` with `kilo.` dropped (`toolWireName`:
  `kilo.terminal/list` is `desktop_terminal_list`); permission rules use that
  wire name.
- Input is validated against `input` before `run`. Return any JSON value;
  throw to fail the call (the message goes back to the agent).
- `context`: `chatId`, `workSessionId` and `workspaceId` (from the calling
  chat's stamp, null for external apps), `callId`, `external`, and an abort
  `signal`. Act on the calling work session, never on whatever the person
  has focused.

| Metadata                  | Meaning                                                               |
| ------------------------- | --------------------------------------------------------------------- |
| `title`                   | Shown on the tool call ("Open terminal")                              |
| `approval`                | `ask` makes chats ask before each call (default `auto`)               |
| `requiresSignIn`          | Refused while signed out of Kilo; `signInPrompt` sets the card's copy |
| `readOnly`, `destructive` | Hints for approval and presentation                                   |
| `external`                | Offered to paired external AI apps (default `false`)                  |

Expose the same action as a domain method and, if a person would use it, a
command — all three calling one function. How tools reach Kilo and external
apps, and their trust rules: [Agent tools](../agent-tools.md).

#### What goes in the tool

A tool is a thin adapter: it turns a model's call into a domain method's
input, and the method's result into what the model reads. If a button or
another plugin would have to copy code from the tool to do the same thing,
that code belongs in the method.

| In the domain method                                                  | In the tool                                                                   |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Checking input that every caller must get right                       | Turning the calling chat into explicit input (`workSessionId`, `workspaceId`) |
| Creating, opening, prompting; finding and reusing what already exists | Agent-only rules: no subagents, limits per chat, named conda channels only    |
| Undoing partial work when a step fails                                | Reading loose model input ("opus", a relative path)                           |
| Recording who asked for it                                            | The description, the input schema and the shape of the result                 |

- Keep agent-only rules out of the method: they would restrict people and
  other plugins too.
- Methods throw `KernelError`; any other error reaches the tool, and so the
  agent, as "The operation failed."
- A tool that makes one call to an existing method (open a pane of a kind)
  needs no method of its own.

### Shaping chats and Kilo (main)

| Extension point             | Kind | Use it to                                                                                                                                                              |
| --------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kilo.core/chat-config`     | A    | `configure({ chatId, directory, workSessionId, workspaceId })` → `{ disableTools, instructions, permissions }` for a chat                                              |
| `kilo.core/tool-approval`   | D    | Answer `"proceed"`, `{ ask }` or `{ reject }` per tool when a chat is created (`input` undefined): ask adds an ask rule, reject a deny rule; fails closed              |
| `kilo.core/ai-provider`     | A    | Add an AI provider entry (and the env it refers to) to Kilo's config                                                                                                   |
| `kilo.core/mcp-server`      | A    | Add an MCP server to Kilo: static `{ command, args, env }` in metadata (`${resources}` is resolved by the kernel to the contributor's own folder) or an implementation |
| `kilo.core/agent-extension` | A    | Add an agent, command, skill folder or Kilo plugin to Kilo, all data in metadata (`${resources}` is resolved by the kernel to the contributor's own folder)            |
| `kilo.core/server-env`      | A    | Give the Kilo server process environment variables (`read()`, optional `subscribe`); `PATH`, proxies and `KILO_`/`XDG_`/loader variables are never taken               |

## How tool calls look (`kilo.chat/tool-renderer`)

By default a call shows as one line with its title. To draw a card instead:

```jsonc
"kilo.chat/tool-renderer": [{ "id": "greet", "tools": ["example.hello/greet"], "standalone": false }]
```

```tsx
import { ToolRenderer, type ToolRendererProps } from "@kilo-desktop/plugin-chat/contracts";

sdk.extensions.implement(ToolRenderer, "greet", { component: GreetCard });

function GreetCard(props: ToolRendererProps) {
	const { result, status, Original } = props;
	if (status.type !== "complete") return <Original {...props} />; // the default while running
	return <Card>{(result as { greeting: string }).greeting}</Card>;
}
```

- `tools` name desktop tools by their `kilo.core/tool` contribution key
  (`example.hello/greet`, never the wire name) and Kilo's built-in tools by
  name (`bash`, `read`). `mcpTools` match any MCP server's tool by its local
  name after the `{server}_` prefix (`read_page` matches `pages_read_page`,
  `pagesdev_read_page`, …); exact `tools` matches take precedence over
  `mcpTools`. The highest-priority renderer for a tool draws it and gets the
  next one as `Original` — render it to wrap or decorate the default.
- `ToolRendererProps` is kilo.chat's own shape (`toolCallId`, `toolName`,
  `args`, `argsText`, `result`, `isError`, `status` running / complete /
  incomplete / requires-action), not the chat library's or Kilo's types.
- `standalone: true` keeps calls out of activity groups and the settled
  turn's fold (cards that stay actionable); `inline: true` (or `isInline(call)`
  next to `component`) keeps calls inside the turn's fold and activity group
  without wrapping them in a collapsed subgroup disclosure; `category` puts
  them in a built-in group (`editing`, `terminal`, `web`…).
- To pull out only some calls (a failure the person can fix), implement
  `isStandalone(call)` next to `component`; it is asked of the tool's
  highest-priority renderer. kilo.environments uses it for package policy and
  Anaconda sign-in failures.
- `toolResultText(result)` reads a call's output as text (a string, or an
  MCP result's text content).
- kilo.chat ships its own renderers for Kilo's built-in tools through this
  point.

### Other transcript points

| Extension point                 | Use it to                                                                                                                                                                                                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `kilo.chat/mcp-app`             | Show an interactive MCP App widget (`resourceUri: "ui://…"`) for a tool's calls, matched like `tool-renderer`; `loadHtml` serves it from your plugin, else it is read from the tool's MCP server (`serverId`)                                                            |
| `kilo.chat/markdown-extension`  | Add remark plugins and component decorators to the agent's replies (file paths as links); made once per transcript from `{ workSessionId, workspaceFolders }`                                                                                                            |
| `kilo.chat/permission-renderer` | Add details and policies to permission and question cards: `permissionTitle`, a `PermissionDetail` view, `allowAlways` / `showPatterns` (return false to hide "Always allow" or the patterns), a question `optionWarning`                                                |
| `kilo.chat/reply-highlight`     | Highlight a passage in an agent reply; made once per transcript from `{ workSessionId, chatId }`, returns `{ current, subscribe }` with the active `{ messageId, exact, prefix?, suffix?, startHint? }` or null; kilo.chat anchors and paints it over the rendered reply |

A `permission-renderer` with `tools` (contribution keys) applies its
permission parts only to requests from those desktop tools — matched on
kilo.core's `PermissionRequest.toolKey`, never on wire names. `permissions`
limits them to requests for those Kilo permissions, for ones no desktop tool
raises (a Kilo plugin's `context.ask`). A request matching either applies;
with neither, they apply to every request.

A `reply-highlight` implementation supplies only the reply target and quote:
`exact` plus optional `prefix` and `suffix` (short context, around 32
characters) and `startHint` (a best-effort offset in the reply's rendered
text). kilo.chat finds it in the rendered `[data-reading-surface="reply"]`
text, paints it with the CSS Custom Highlight API under
`kilo-reply-highlight` (priority `-2`, below saved highlights and find),
clears it when `current()` returns null, and keeps the highlighted reply
mounted while it is active even when the transcript window would otherwise
replace it with a placeholder. `subscribe` notifies when the source may have
changed. An external user plugin declares the contribution in its manifest
and binds its source with:

```jsonc
"kilo.chat/reply-highlight": [{ "id": "active-passage" }]
```

```js
sdk.extensions.implement(
	{ id: "kilo.chat/reply-highlight" },
	"active-passage",
	(context) => source,
);
```

### Reply hover actions (`kilo.chat/reading-rail-action`)

Add a button beside **Read from here** when someone hovers over a block
of an agent response. This popup belongs to the transcript only. It does
not appear inside Reading Mode, on plans or in file previews.

In a user plugin's `plugin.json`, add the requirement and contribution:

```json
{
	"requires": { "kilo.chat/reading-rail-action": "optional" },
	"contributes": {
		"extensions": {
			"kilo.chat/reading-rail-action": [
				{ "id": "copy-block", "title": "Copy block", "priority": 100 }
			]
		}
	}
}
```

In the renderer entry's `register(sdk)`, reference the point by ID, without
importing chat. A `run` alone gives you a button labeled with `title`:

```js
sdk.extensions.implement({ id: "kilo.chat/reading-rail-action" }, "copy-block", {
	run: ({ blockText }) => navigator.clipboard.writeText(blockText),
});
```

Actions appear in descending priority. Chat's `read-from-here` has priority 1000. Each action gets a frozen `ReadingRailActionContext` with `surface: "chat"`,
`workSessionId` and `chatId` (each string or null), `messageId` (string),
`blockIndex` (zero-based within that reply), `blockText` (rendered block text),
`markdown` (final answer after the last tool call), and `renderedText` (the
reply's rendered text, indexed as for selection actions). No DOM nodes are shared.

For a stateful action, supply `Button({ context, children })` in the implementation.
It can use your plugin's hooks and return `children({ icon: MyIcon, iconOnly: true })`.
`icon` is a component accepting `className`. Omit `iconOnly` to show the label
too. `label` overrides the title, tooltip and accessible name. `shortcut` adds a
hint, not a key binding. Set `hidden` or `disabled` as needed. A button's own
`run(context)` takes precedence over the implementation's `run(context)`.
Either may return a promise. Chat dismisses the popup on activation and logs
errors without interrupting the conversation.

### Selection actions (`kilo.chat/selection-action`)

The floating toolbar next to selected reply text (in the transcript, or in the
Focus reader) is built from `kilo.chat/selection-action` contributions. A
contribution is metadata in `plugin.json` plus a renderer implementation (or a
command when no code is needed):

```jsonc
"requires": { "kilo.chat/selection-action": "optional" },
"contributes": {
	"extensions": {
		"kilo.chat/selection-action": [
			{ "id": "quote", "title": "Insert quote", "priority": 500 }
		]
	}
}
```

```tsx
import {
	SelectionAction,
	type SelectionActionStateProps,
} from "@kilo-desktop/plugin-chat/contracts";

function InsertQuoteButton({ context, children }: SelectionActionStateProps) {
	const busy = useDomainObjectState(ExampleStore, (state) => state.busy);
	return children({
		icon: QuoteIcon,
		label: "Insert quote",
		disabled: busy,
		run: () => insertSelection(context.mode === "save" ? context.markdown : context.item.text),
	});
}

sdk.extensions.implement(SelectionAction, "quote", { Button: InsertQuoteButton });
```

A contribution's `title` is its label and accessible name. A `Button`
component gets `{ context, children }`: read your own domain objects with hooks
and return `children({ icon, label, ariaLabel, iconOnly, disabled, hidden,
dividerBefore, keepOpen, run })` — the menu draws the button. Use `iconOnly`
with `ariaLabel` for an icon-only button, and `dividerBefore` to separate a
group. Without a `Button`, the menu draws a label button with `title`; a
`run(context)` implementation or `command` metadata that runs the command with
the context as its argument handles the click. Actions are ordered by priority,
highest first; but many actions or long labels scroll horizontally inside the
toolbar (each label truncates at `16rem`), and the toolbar clamps to the window.

`context` is a snapshot taken when the selection opens, so an async action is
never affected by later selection changes or menu dismissal. It always has
`workSessionId`, `chatId`, `messageId` and `surface` (`"chat" | "focus"`), plus:

- `mode: "save"` for newly selected reply text: `quote` (`{ exact, prefix,
  suffix, startHint }`, with ~32 characters of context and `startHint` indexing
  into `renderedText`), `markdown` (the reply's final answer after its last tool
  call, without reasoning or tool calls) and `renderedText` (the text of the
  reply's rendered reading surfaces, which `quote.startHint` indexes).
- `mode: "remove"` for a click on already saved text: `item`, the saved
  `SavedItem` being acted on.

Clicking an action runs it with the snapshot, then dismisses the menu by
default; `keepOpen: true` lets an action replace or dismiss it itself (Save
switches to Remove in place). Escape and a press outside dismiss it, and a
press inside the toolbar keeps the selection. Errors from an action's `run`
are caught and logged without breaking the menu or chat. Each button has a
stable `data-qa-id`: `chat-selection-menu-<pluginId>.<id>` for other plugins,
and `chat-selection-menu-<id>` for kilo.chat's built-ins.

kilo.chat ships its Save, Remove and Copy buttons through this point
(`kilo.chat/save`, `kilo.chat/remove`, `kilo.chat/copy`, with data-qa-ids
`chat-selection-menu-save`, `chat-selection-menu-remove` and
`chat-selection-menu-copy`; Save and Remove swap in place, and Copy is icon-only
behind the divider).

## The composer

### Actions (`kilo.chat/composer-action`)

Buttons, menus, popovers or your own view in the composer:

```jsonc
"kilo.chat/composer-action": [
	{ "id": "say-hello", "slot": "toolbar", "kind": "action", "title": "Say hello", "command": "example.hello/say-hello" }
]
```

A `kind: "action"` with a `command` needs no code: clicking runs the
command. Otherwise implement it:

| `kind`    | Implementation                                             |
| --------- | ---------------------------------------------------------- |
| `action`  | `{ kind, Button?, run?(context) }`                         |
| `menu`    | `{ kind, Menu }`, handing over `{ items, value?, select }` |
| `popover` | `{ kind, Trigger?, Content }`                              |
| `view`    | `{ kind, Component }` drawn as-is (a branch label)         |

`Button`, `Menu` and `Trigger` are components the composer renders while
the action shows, with `{ context, children }`: read your domain objects
with hooks and return `children(value)` — the button's label, icon and
state (or the menu) — and the composer draws it:

```tsx
function SyncButton({ children }: ComposerActionStateProps<ComposerActionButton>) {
	const syncing = useDomainObjectState(Sync, (state) => state.running);
	return children({ icon: RefreshCwIcon, busy: syncing });
}
```

`context` has `workSessionId` (null on the New Session
page, where the first send creates the work session), `chatId` (null for a
draft), `directory`, `workspaceId` and `workspaceFolders`. Slots: `toolbar`,
`toolbar-end` (before send), `footer` (under a chat's composer in a work
session, from before its first message) and `draft-footer` (under the New
Session page's composer, before there is a work session). Actions are
ordered by priority, highest first; kilo.chat's attach, agent, model and
approval controls come through the point too.

### Mentions (`kilo.chat/composer-mention`)

Typing a trigger lists what your source finds; a chosen item becomes a chip
and is resolved into the message when it is sent:

```jsonc
"kilo.chat/composer-mention": [{ "id": "todos", "trigger": "#", "title": "Todos" }]
```

```ts
sdk.extensions.implement(ComposerMention, "todos", {
	search: async (query, { workSessionId, signal }) =>
		(await todos.find(query, signal)).map((todo) => ({ id: todo.id, label: todo.title })),
	resolve: async (item) => ({ text: `Todo ${item.label}: ${await todos.body(item.id)}` }),
});
```

`resolve` returns `text` to put in the item's place and/or `files` to send
with the message. The trigger is one character other than `/` (slash
commands).

### Slash commands (`kilo.chat/client-slash-command`)

The `/` menu lists the Kilo server's commands for the chat's folder (its
commands, skills and MCP prompts) and **client** commands: `kernel/command`s
that run in the window instead of being sent to the agent (`/compact`). The
plugin contributes the command; a `client-slash-command` entry places it in
the menu, and kilo.chat decides what it is given:

```jsonc
"kernel/command": [
	{ "id": "wave", "title": "Wave at the agent", "palette": false }
],
"kilo.chat/client-slash-command": [
	{ "id": "wave", "command": "acme.tools/wave", "name": "wave", "aliases": ["hi"] }
]
```

```ts
sdk.extensions.implement(
	KernelCommand,
	"wave",
	slashCommandHandler(({ chatId, directory, selection, running }) =>
		greet(chatId, selection.model),
	),
);
```

Picking the command in the menu, or sending a draft that starts with
`/wave` (or an alias), clears the composer and executes the command with a
`ClientSlashCommandContext` as its argument; arguments typed after the name
are ignored and nothing is sent. The context is the composer's (as for
actions) plus the pane's `selection` (agent, model, variant) and whether
the chat is `running`. `slashCommandHandler` checks it and hands it to the
function, which shows its own toasts for anything it refuses; a command
that throws is reported as `/wave failed`. The menu shows the placement's
`description`, or the command's title, and lists the placement only while
its command is available (implemented, its `when` holding).

The palette, keybindings and the app menu run commands without that
context, and `slashCommandHandler` ignores such runs, so declare a command
meant for `/` with `palette: false` and no keybinding.

As in Kilo's VS Code extension, client commands are listed first (Actions)
and hide a server command of the same name; aliases match when searching or
sending but never hide a server command, and a server command's exact name
wins over a client alias. Of two placements with one name, the higher
priority is kept.

A prompt template (text the agent runs, with `$ARGUMENTS`) is not a client
command: contribute it to `kilo.core/agent-extension` (`type: "command"`) so
the server lists and runs it.

### Driving the composer

The per-window `kilo.chat/composer` domain object has `focus` and `insert`
(append text to a work session's composer, e.g. "Fix in chat"; both open
the work session's Agent pane if it isn't shown, and default to the
window's open work session) and `startChat({ text, workspaceId })` (a new
work session with an Agent pane and the text in its composer, as the New
Session page does). kilo.chat may be absent — hide such actions when
`sdk.domainObjects.get(Composer)` is null. Unsent text lives in
`kilo.chat/drafts`.

The model picker reads kilo.core's `kilo.core/models`. A local model server
also contributes to `kilo.chat/model-source`: its rail in the picker, starting
it, and loading a model before a prompt.
