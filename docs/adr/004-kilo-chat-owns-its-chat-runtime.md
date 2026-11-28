# ADR-004: kilo.chat Owns Its Chat Runtime and UI

**Status:** Accepted. Supersedes the "kilo.chat's runtime is a fork" decision
of [ADR-003](003-desktop-runs-on-kilo-v2.md).

## Context

ADR-003 moved Desktop to Kilo v2 and kept kilo.chat on assistant-ui by
forking `@assistant-ui/react-opencode` into `plugins/chat/react-opencode` and
rewriting it on v2. After that rewrite almost nothing of upstream was left,
but kilo.chat still paid for the integration:

- v2 messages were projected into assistant-ui `ThreadMessage`s, and the UI
  then reached back into the projection's metadata for the v2 data it needed.
- Each pane ran its own runtime and controllers, so the agent, plan and
  subagent panes loaded the same chat several times.
- The runtime's thread list forced optimistic thread-id swaps, a single
  runtime whose store contents were swapped, every mid-run send routed
  through `steer`, and a draft's first message lost when its pane closed.
- `@assistant-ui/core`, `store` and `tap` were pinned through pnpm overrides
  and Vitest dedupe lists so Vite bundled one `AssistantContext`, which kept
  Dependabot from upgrading the family.

## Decision

kilo.chat owns its chat runtime and its chat UI; no assistant-ui package or
fork remains.

- **One store per window.** `ChatStore` (`src/web/runtime/store/`) holds every
  Kilo v2 session the window shows, fed by one event stream, with snapshot
  plus overlay hydration, background history reads, gap bridging on
  reconnect, retention, an outbox and drafts held in the store. Panes read it
  through `useSyncExternalStore` selectors.
- **Pure projection and state machines.** The transcript is a pure projection
  of stored messages into rows that reference parts
  (`src/web/timeline/`), and scrolling, history loading, disclosure and turn
  phase are pure machines.
- **UI on shadcn AI Elements.** Transcript rows, attachments and the composer
  chrome are built on shadcn components copied into `packages/ui` (`Trace`,
  `Message`, `Attachment`, `MessageScroller`, `PromptInput`). The composer
  is kilo.chat's own Lexical editor with a typeahead menu, and markdown
  renders with `@pierre/words`.
- **Contracts unchanged** for contributing plugins, except
  `kilo.chat/markdown-extension`, which became renderer-neutral for Words.

The store's design follows opencode desktop's client (window-wide data,
connection handling, timeline projection); `history-machine.ts` is adapted
from it and credited in `plugins/chat/THIRD_PARTY_NOTICES.md`.

## Consequences

- Each chat loads once per window, and the data-layer bugs of the fork
  (reconnect backoff, per-event notifications, snapshots overwriting live
  events, eager history reads, missing child-session resync, unadmitted
  `/command` bubbles) are gone with it.
- kilo.chat maintains its own composer, typeahead and transcript, which
  assistant-ui provided before.
- The pnpm overrides, Vitest dedupe entries and Dependabot ignore for
  assistant-ui are removed, along with its agent skills and licence notices.

## Rejected Alternatives

- **Keeping the fork** with a thinner adapter: the projection and runtime
  were the source of the workarounds, and nothing tracked upstream any more.
- **Replacing only the UI** and keeping assistant-ui's runtime: the
  per-pane runtime and its thread list caused the duplicate loads and lost
  first messages.

## Amendment: the transcript is not virtualized

The transcript was first virtualized with `@tanstack/react-virtual`, following
`MessageScroller`'s virtualization recipe. That recipe hides the rows from the
scroller, so turn anchoring, reopening at the last prompt, keeping the reader's
place on prepend and visibility tracking could not run, and kilo.chat
re-implemented them. The transcript now renders every turn as a real
`MessageScrollerItem`, as the component's docs set it up, and the scroller owns
those behaviors. The last prompt's turn and the item above it are always built
and laid out, because the scroller places a turn from their real height. Older
turns mount as empty items of an estimated height and are built as the reader
nears them; once built they keep `content-visibility: auto`. Opening, switching
and showing a long chat's whole history cost about what the virtualized list
did, or less.
