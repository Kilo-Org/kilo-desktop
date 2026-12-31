# Kilo Desktop Security Architecture Overview

## Document metadata

| Field            | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Audience         | Customer security reviewers, technical due-diligence teams, and readers of the source code                                                                                                                                                                                                                                                                                                                                                                                        |
| Document version | 1.16                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Document owner   | Kilo engineering                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Codebase version | General review: 0195dc5b (2026-11-10); release credential update: 2026-12-02; conda credentials update: 2026-12-03; NVIDIA model catalog update: 2026-12-03; conda policy lookups update: 2026-12-07; user plugins update: 2026-12-08; conda TLS trust update: 2026-12-11; Kilo Activity discovery and previews: 2026-12-23; Kilo Activity GitHub source and background checks: 2026-12-28; Kilo Activity to-do list: 2026-12-29; Kilo Activity background task start: 2026-12-30 |
| Review cadence   | Quarterly, and before material trust-boundary, data-flow, or distribution changes                                                                                                                                                                                                                                                                                                                                                                                                 |

## Version history

| Version | Date       | Summary                                                                                                                                                                                                 |
| ------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.0     | 2026-11-05 | Established the repository-backed security architecture overview: topology, trust boundaries, identity and access model, data flows, controls, and integration inventory.                               |
| 1.1     | 2026-11-09 | Agent controls: the application layers approval rules over the user's Kilo permission configuration for shell commands the CLI cannot otherwise constrain.                                              |
| 1.2     | 2026-11-09 | Targeted update: frames in application windows have no peer-to-peer (WebRTC) networking or application bridge, and agent-generated pages stay in the frame they were delivered to.                      |
| 1.3     | 2026-11-10 | Feature flags: a signed-in Anaconda account's identifier and email join feature-flag evaluation as a linked account.                                                                                    |
| 1.4     | 2026-11-13 | Clarified notebook daemon identity verification while moving the embedded runtime to its stable release channel.                                                                                        |
| 1.5     | 2026-12-02 | Documented the workload identity option for release signing credentials and source-map uploads.                                                                                                         |
| 1.6     | 2026-12-03 | Conda credentials: the bundled conda bridge authenticates to Anaconda's governed package repository with the signed-in user's Anaconda API key, and never with repository tokens.                       |
| 1.7     | 2026-12-03 | Integrations: an optional NVIDIA model catalog reads NVIDIA's published inference recipes and downloads models from Hugging Face, checked against the host's published hashes.                          |
| 1.8     | 2026-12-07 | Conda policy lookups: the application asks the bundled conda bridge which organization package policies apply to the user's channels; the bridge reads them from Anaconda's services with the same key. |
| 1.9     | 2026-12-08 | User plugins: users can run their own application plugins as trusted code, off by default and approved per plugin for its exact files.                                                                  |
| 1.10    | 2026-12-11 | Conda TLS trust: the bundled conda bridge validates package-channel certificates against the operating-system certificate store by default, above system-wide conda configuration and below the user's. |
| 1.11    | 2026-12-23 | Kilo Activity: documented user-authorized discovery through official MCP services, limits on agent reads, model inputs, and local storage.                                                              |
| 1.12    | 2026-12-23 | Kilo Activity: clarified local storage of Jira issue previews alongside quoted Slack messages.                                                                                                          |
| 1.13    | 2026-12-28 | Kilo Activity: documented GitHub as a discovery source read through the user's GitHub CLI, whose sign-in the application cannot narrow.                                                                 |
| 1.14    | 2026-12-28 | Kilo Activity: documented opt-in background checks, which repeat the same limited read-only check while the application is running.                                                                     |
| 1.15    | 2026-12-29 | Kilo Activity: documented local storage of tasks the user adds, with notes and attached files, and the links sent to discovery so handled work is not suggested again.                                  |
| 1.16    | 2026-12-30 | Kilo Activity: starting a task sends it to the agent directly instead of leaving it unsent for review.                                                                                                  |

## Maintainer agent update prompt

Use the following prompt when refreshing this document after repository changes. The prompt is intentionally self-contained so an agent can perform a repository-backed review without treating the current document as the sole source of truth.

```text
You are a software security engineer updating docs/security-architecture-overview.md for a customer security review.

Goal:
Refresh the document so it accurately describes the current Kilo Desktop repository's high-level security architecture: application topology, trust boundaries, identity and access model, data categories and local persistence, core data flows, security controls, third-party integrations, privacy handling, and shared responsibility. Keep it customer-facing: enough resolution for clarity and confidence without exposing internal operational detail.

Level of detail:
Kilo Desktop changes quickly, so the document describes boundary classes and control principles rather than individual features. Include a claim only if it would still hold after a typical month of feature work. Describe a new feature through the boundary class it falls under; add a trust-boundary row, data flow, or integration only when a change introduces a new kind of boundary, a new category of data leaving the machine, or a new external service. Leave per-feature mechanisms, tool-by-tool behavior, and feature-flagged or experimental capabilities to the code and plugin documentation.

Required workflow:
1. Read AGENTS.md, CONTEXT.md, docs/plugin-architecture.md (security sections), docs/agent-tools.md, and the current document.
2. Review repository changes since the document's Codebase version commit, then verify every claim in the document against the current implementation rather than trusting the document. Check for new boundary classes by looking at plugin manifests (host permissions, protocols, embedded hosts, agent tools), child processes the app spawns, local listeners and sockets, credential stores, outbound network destinations, and the build, signing, update, and release paths. For a full refresh, research areas in parallel (for example: Electron shell and kernel; agent, chat, and accounts; local helpers; telemetry, update, and release) and mark each existing claim as confirmed, partly true, or false against the code.
3. Distinguish repository-supported facts from live configuration. Do not claim that a provider, region, route, rollout, retention period, encryption setting, or signing configuration is active unless the evidence supports that claim. Use the labels Platform dependency, Feature-dependent, Customer-configured, Runtime-selected, or Production validation required.
4. Keep diagrams and narrative at a logical architecture level. Do not publish internal routes, hostnames, ports, URLs, environment-variable names, secret names, header names, token formats, class names, machine identifiers, retry counts, or file:line references. Vendor and product names are fine.
5. Describe controls as implemented. Never overclaim (for example "all", "every", "never", "only") unless the code enforces it everywhere; when a control has exceptions, state the principle at a scope where it holds. Keep the existing section structure.
6. Re-check customer-sensitive areas explicitly: renderer and embedded-content isolation, local listener authentication, agent tool approval, credential storage, artifact and update integrity, telemetry consent and identity linkage, feature-flag identity, and customer-configured integrations.
7. Update Mermaid diagrams, tables, and the Codebase version field. When the refresh changes the document, add one concise version-history row describing it and bump the Document version; preserve prior history rows.
8. Ensure the integration inventory reflects current repository support while making clear that live configuration requires environment-specific validation.
9. Validate the finished Markdown: run pnpm exec oxfmt docs/security-architecture-overview.md, inspect the diff, statically inspect Mermaid fences and syntax, and grep the file for hostnames, ports, environment-variable names, and file:line references (for example: grep -nE ':[0-9]+\b|https?://|localhost|127\.0\.0\.1|\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\.(com|org|io|ai|net)\b' docs/security-architecture-overview.md), then review every match; the match on this step's own pattern is expected.

Important constraints:
- This is not a penetration-test report, DPA, subprocessor list, or compliance attestation.
- Do not copy stale provider, residency, certification, privacy, or continuity claims from historical documentation without current evidence.
- Do not log, print, or copy credential values while researching.
- Keep legal and contractual claims in the authoritative legal or compliance documents; link or defer to them where appropriate.
- If live configuration is unavailable, state the validation requirement instead of guessing.
- Behavior implemented by bundled third-party components that this repository only configures (Kilo CLI, conda bridge, notebook daemon, local model runtime) belongs in the validation checklist, not stated as fact.
```

## 1. Purpose and scope

This document provides a high-level security architecture overview of Kilo Desktop, an Electron desktop application for agentic coding and data science work. It describes the logical application topology, trust boundaries, identity model, major data flows, local persistence, and external integrations represented by the current repository.

Kilo Desktop is evolving quickly, so the document describes boundary classes and control principles rather than individual features. It does not publish internal routes, ports, resource identifiers, secret names, or low-level runtime settings, and it does not replace a penetration-test report, data processing agreement, subprocessor list, or compliance attestation.

The repository establishes architectural intent and application-level controls. Some properties depend on the build and distribution environment — signing and notarization, the deployed update feed, configured service projects, and live service configuration — and require environment-specific validation (see section 12).

## 2. Executive overview

Kilo Desktop is a local application. Customer work happens on the customer's machine with the user's own operating-system privileges, and reaches external services through the flows summarized in section 6.3.

- **Electron shell.** A privileged main process hosts the application. Application windows run sandboxed, context-isolated renderers without Node.js access, and reach privileged operations through a narrow bridge that the main process verifies and validates.
- **Plugin kernel.** Product features are bundled, first-party plugins on a product-agnostic kernel. Plugins interact through the kernel's declared commands, extension points, and shared objects, and reach host capabilities through permissions declared in their manifests. Application plugins are bundled at build time; marketplace items extend the agent, not the application. Users can also run their own user plugins (`Feature-dependent`): trusted code with the application's privileges, off by default and approved by the user one plugin at a time.
- **Agent runtime.** Agentic work is performed by the bundled Kilo CLI, which runs as a local process. It holds the user's Kilo account and model-provider credentials, talks to the model providers and MCP servers the user configures, and calls tools the application offers through an authenticated local endpoint.
- **Local helper processes.** Bundled helpers manage Python environments, execute notebooks, and optionally serve models on the device; terminals run interactive shells.
- **Embedded content.** Remote web pages, agent-generated pages, MCP-supplied interfaces, and embedded tool interfaces are rendered in isolated guest views or frames on dedicated origins.
- **External services.** The Kilo platform, model providers, Anaconda services, package channels, update distribution, product analytics, crash reporting, feature flags, websites the user opens, user-configured MCP servers, and optional collaboration services the user authorizes.

The architecture separates untrusted content from privileged operations through process isolation, a verified and validated IPC boundary, authenticated local channels, workspace path authorization, and approval controls on agent actions.

## 3. Logical application topology

```mermaid
flowchart LR
  subgraph machine["User Machine"]
    subgraph renderer["Sandboxed Renderer Windows"]
      ui["Application UI"]
      embedded["Embedded frames and browser guests"]
    end
    subgraph mainproc["Electron Main Process"]
      kernel["Plugin kernel and bundled plugins"]
      gateway["Agent-tool endpoint"]
    end
    subgraph helpers["Local Helper Processes"]
      cli["Kilo CLI"]
      others["Conda bridge, notebook daemon, local model server, terminals"]
      tools["git, GitHub CLI, editors"]
    end
    stores["Local data and credential stores"]
  end

  subgraph external["External Services"]
    kilo["Kilo platform"]
    models["Model providers"]
    anaconda["Anaconda services"]
    packages["Package channels"]
    updates["Update distribution"]
    ops["Analytics, crash reporting, feature flags"]
    mcp["User-configured MCP servers"]
    sources["User-authorized collaboration services (optional)"]
    web["Websites"]
  end

  ui --> kernel
  ui --> cli
  kernel --> cli
  kernel --> others
  kernel --> tools
  kernel --> stores
  cli --> gateway --> kernel
  cli --> kilo
  cli --> models
  cli --> mcp
  kernel --> sources
  kernel --> anaconda
  others --> packages
  kernel --> updates
  kernel --> ops
  embedded --> web
```

### Component summary

| Layer                   | Description                                                                                      | Security relevance                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Renderer windows        | Application UI for the bundled plugins                                                           | Sandboxed and context-isolated, without Node.js; content security policy; reach privileged operations through the kernel bridge          |
| Embedded content        | Browser pane, agent-generated pages, MCP-supplied interfaces, terminal and notebook interfaces   | Isolated guest views or frames on dedicated origins with their own content policies                                                      |
| Main process and kernel | Kernel, host capabilities, plugin main-process code, agent-tool endpoint                         | Privileged; verifies callers, validates calls, enforces declared permissions                                                             |
| Kilo CLI                | Agent runtime: chats, model calls, MCP servers, Kilo credentials                                 | Local process reached over an authenticated loopback channel; runs agent actions with the user's privileges                              |
| Other helper processes  | Environment management, notebook execution, local model serving, terminals, developer tools      | Separate operating-system processes over standard I/O, local sockets, or authenticated loopback channels                                 |
| Local stores            | Per-plugin storage, CLI data, shared Anaconda credentials, browser session, environments, models | Data at rest on the user's machine, protected by operating-system account permissions                                                    |
| External services       | Platform, model, package, update, operational, MCP, and web destinations                         | Explicit outbound trust boundaries; TLS for platform and vendor services, and the configured transport for customer-configured endpoints |

## 4. Trust boundaries

```mermaid
flowchart TB
  subgraph b1["Boundary 1: Untrusted Input"]
    content["Web content, MCP and tool output, model output, repository content, deep links"]
  end

  subgraph b2["Boundary 2: Sandboxed Renderer"]
    rend["Application UI, embedded frames, browser guests"]
  end

  subgraph b3["Boundary 3: Privileged Main Process"]
    main["Kernel, host capabilities, plugin main code"]
  end

  subgraph b4["Boundary 4: Local Helper Processes"]
    helper["Kilo CLI and other helpers"]
  end

  subgraph b5["Boundary 5: Local Data and Credentials"]
    data["Plugin storage, CLI data, credential stores"]
  end

  subgraph b6["Boundary 6: External Services"]
    svc["Platform, providers, packages, updates, operations, MCP servers, websites"]
  end

  content --> rend
  content --> helper
  rend --> main
  rend --> helper
  main --> helper
  helper --> main
  main --> data
  helper --> data
  main --> svc
  helper --> svc
```

| Boundary                            | What crosses it                                                                                                        | Primary controls represented in the repository                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Renderer to main process            | Calls, commands, state, and events between windows and the kernel                                                      | Calls accepted only from the application's own windows and origin; the caller's process derived from the transport rather than the request; call inputs and outputs schema-validated; host capabilities gated by manifest permissions; sensitive methods check their caller explicitly; unexpected errors scrubbed before crossing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Window and operating-system surface | Navigation, external links, deep links, clipboard, dialogs                                                             | Navigation away from the application and new windows handed to the system browser; external links limited to an allowlist of schemes; deep links can only open declared in-app pages; clipboard access is write-only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Embedded and untrusted content      | Remote web pages, agent-generated pages, MCP-supplied interfaces, embedded tool interfaces                             | Browser pane in a separate browser session with web permissions denied and no access to the application bridge; agent-generated pages and MCP-supplied interfaces in sandboxed frames; frames within application windows get no application bridge and no peer-to-peer (WebRTC) networking, which content security policies cannot restrict; an agent-generated page cannot move its frame to another embedded document to be delivered again; embedded interfaces on dedicated origins with host-specific content security policies; embedded hosts and custom schemes registered only under names a plugin declares                                                                                                                                                                                                                                                                                      |
| Local helper processes              | Requests, credentials, and event streams between the application and its helpers                                       | Loopback listeners by default, authenticated with credentials generated at launch; standard I/O where no listener is needed; helper processes verified when the application starts or attaches to them over a shared local socket                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Agent and tools                     | Agent actions, application tool calls, MCP tool calls                                                                  | Application tools come from main-process plugin code and validate their inputs; in Kilo chats, tools declare an approval policy, and tools that change Python environments ask per action unless the user turns on auto-approve; other chat actions follow the user's Kilo permission configuration; discovery uses a separate session with allowlisted reads of authorized sources; external apps the user pairs reach only the tools offered to them, each with its own revocable credential; MCP and tool output treated as untrusted                                                                                                                                                                                                                                                                                                                                                                   |
| Workspace files and developer tools | File browsing, editing, renaming and trashing, git operations, editor launches, terminals                              | File browsing, editing, renaming, moving to the OS trash, and git operations authorized against the folders the user registers as workspaces, except cloning a repository into a new folder the user chooses for a new workspace (renames and trashing act on the entry itself, never following a symlink out of its folder, and refuse the workspace folder itself, git metadata, and Kilo's worktree folders (`.kilo/worktrees`); the entry is named as its folder lists it, and on Windows names the Win32 APIs would reinterpret (trailing dots or spaces, `:` streams, device names) are refused, so no alias such as `.git.` or an 8.3 short name reaches a protected entry; trashing asks the user first, and the host's trash primitive is reachable only from main-process code, never from windows); git, the GitHub CLI, and editors run with the user's privileges from the user's environment |
| Credentials                         | Kilo account, model-provider, Anaconda, and helper credentials; discovery OAuth grants                                 | Kilo sign-in performed by the CLI, with no Kilo token material used by desktop code; Anaconda credentials released only to permitted main-process callers, and read from the shared Anaconda credential store by the bundled conda bridge to authenticate package requests to Anaconda's governed repository and to look up the package policies of the user's organization; discovery grants encrypted locally with keychain-held keys; helper credentials generated per launch; application logging conventions exclude credentials                                                                                                                                                                                                                                                                                                                                                                      |
| Network egress                      | Outbound traffic to external services                                                                                  | TLS through the platform network stack for application requests, honoring system proxy settings and using the platform's standard certificate validation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| User plugins                        | User-written plugin code loaded from the user's plugins folder into the main process and windows (`Feature-dependent`) | Off by default; per-plugin approval in a native dialog that shows the plugin's identity, folder, and file digest, pinned to that digest; the main process loads a plugin's modules only from its approved files, held in memory, and refuses any other file a plugin imports, and windows are served those approved files from the application's origin (window code can still import other modules the application serves, as it runs with the application's privileges); loaded only at launch and never in safe mode; manifests declaring reserved identities, custom schemes, embedded hosts, or application-level permissions refused (a declaration check, not an isolation boundary: approved code runs with the application's privileges)                                                                                                                                                          |
| Update and release                  | Update metadata and packages; build artifacts                                                                          | Update feed fixed at build time and served over HTTPS; platform code signing, with packages checked before installation; frozen dependency lockfile and pinned, integrity-checked helper artifacts; publishing refuses unsigned macOS and Windows builds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

**Production validation required — release credentials.** Dedicated GitHub workflows can exchange their workload identity for release credentials. Only macOS identities receive Apple signing material. Packaging uses the selected bundle in the same step, without passing raw credentials through step outputs. Dependency installation in those workflows disables lifecycle hooks, and the separate release finalizer has no bundle. Verify the active credential source and workload restrictions before enabling the exchange.

## 5. Identity and access model

### 5.1 Customer authentication

**Kilo account.** Sign-in uses the OAuth 2.0 device authorization grant against the Kilo account service, performed by the bundled Kilo CLI. The user completes authorization in their own browser. The application reads the signed-in state, profile email, and current organization from the CLI over its authenticated local channel and treats the user as signed out when the CLI cannot report a status.

**Anaconda account** (`Feature-dependent`). The user can also sign in to an Anaconda account to use Anaconda services. This uses the OAuth 2.0 authorization code grant with PKCE and a state value in the system browser, returning to a short-lived loopback callback. The resulting access token is exchanged for an Anaconda API key. The Anaconda account is a credential source only; the application's identity remains the Kilo account.

**Collaboration services** (`Feature-dependent`). For Kilo Activity discovery, a signed-in user connects each source separately. Slack and Jira are authorized in the system browser: the main process uses the OAuth authorization code flow with PKCE and validates the expected destination and state on a short-lived loopback callback. These grants do not replace the user's Kilo identity. GitHub uses the account already signed in to the user's GitHub CLI: connecting it records which GitHub account the user approved, and a run stops reading GitHub if the CLI is using a different one.

### 5.2 In-application authorization

Bundled plugins are first-party code, and their main-process code runs with the main process's privileges. User plugins the user chooses to run (`Feature-dependent`) run with the same privileges, in the main process and in application windows. The kernel's permission model therefore organizes and constrains trusted code rather than sandboxing untrusted extensions; what keeps unwanted code out of the application is the user's consent. User plugins are off until the user turns them on, each is approved in a native dialog for a digest of its files (any change asks again), windows receive only the approved files from the application's own origin, safe mode loads none, a plugin imported from an archive is validated in a staging folder and installed disabled (a plugin it replaces is moved to the operating system's trash, never deleted), and their manifests cannot take bundled plugins' identities, register custom schemes or embedded hosts, or declare permissions over the application itself or other plugins. Those manifest checks limit what the kernel grants a user plugin, not what its code can do: its main-process code has full Node.js access, and its window code shares the window with the application's own code and kernel. Its principles are:

- **Verified senders.** Only the application's own windows, on the application's own origin, can use the kernel transport.
- **Transport-derived callers.** The calling process is taken from the transport, never from the request, and windows cannot act as the main process.
- **Validated calls.** Calls and their results are schema-validated, and only declared methods are dispatched.
- **Declared permissions.** Host capabilities require a permission in the calling plugin's manifest, and custom schemes and embedded hosts require a declared name.
- **Explicit checks on sensitive methods.** Methods that hand out control of the agent or release credentials check their caller explicitly, and credentials reserved for the main process are not released to windows. Destructive host capabilities, such as moving files to the trash, are likewise main-process only, so a window reaches them only through a plugin method that authorizes the path.

### 5.3 Local service authentication

Local helper channels are authenticated rather than trusted by address. The application's helper and tool listeners bind the loopback interface by default and require credentials generated when the listener starts or issued when the user pairs an external app. The application passes launch credentials only to the components that need them. Helpers that need no listener communicate over standard input and output. When the application starts or attaches to a helper over a shared local socket, it verifies the helper process. For the notebook daemon, this means the spawned child identity or a pinned executable digest, with trusted macOS signing identities as an alternative for a shared daemon. Moving the embedded notebook runtime to the stable channel preserves those checks; it does not trust a process merely because it owns the endpoint. Serving the local model server on the local network is an explicit user setting.

For discovery, the application opens a separate loopback tool endpoint with a fresh credential for each run. It checks that tool calls belong to the temporary agent session. These tools are not added to the catalogs for ordinary chats or paired external apps.

### 5.4 Credential storage

| Credential                        | Holder                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kilo account credentials          | Held by the Kilo CLI in its own credential store, shared with other Kilo clients                                                                                                                                                                                                                                                                                                                                                   |
| Model-provider API keys           | Stored through the Kilo CLI; the provider settings page lets the user view or replace a stored key                                                                                                                                                                                                                                                                                                                                 |
| Anaconda API key                  | Stored in the Anaconda credential store shared with the Anaconda CLI and conda, in a file or the operating-system keychain according to the shared Anaconda configuration (`Production validation required`); the bundled conda bridge reads it there to authenticate to Anaconda's governed package repository and to look up the package policies of the user's organization, and the application does not pass it to the bridge |
| Discovery OAuth grants            | Encrypted in local plugin storage with a separate key in the operating-system keychain for each application profile, Kilo account, organization, and source. The main process uses the grants without passing the tokens to the renderer or agent. GitHub has no such grant: its credential stays with the GitHub CLI, and the application stores only the approved account's identifier and name.                                 |
| Helper and agent-tool credentials | Generated per launch or per discovery run; tokens for paired external apps are stored as hashes until the user revokes them                                                                                                                                                                                                                                                                                                        |

Credentials at rest rely on operating-system account protections, and application logging conventions exclude credentials.

## 6. Data categories and persistence

### 6.1 High-level data categories

| Data category             | Examples                                                                                 | Typical processing context                                   |
| ------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Identity and account data | Account email, organization, account credentials                                         | Sign-in, account features, authenticated service calls       |
| Workspace content         | Repository files, notebooks, terminal output, git history                                | Agent sessions, notebook execution, file and git views       |
| AI and session content    | Prompts, model responses, tool calls and results, chat history                           | Agent sessions through the CLI and the configured providers  |
| Collaboration data        | Messages, issues, comments, source links, and suggested work                             | User-authorized discovery (`Feature-dependent`)              |
| Configuration             | Preferences, plugin settings, workspaces, MCP servers, installed agents and skills       | Application, CLI, and feature configuration                  |
| Provider credentials      | Model-provider and Anaconda API keys, discovery OAuth grants                             | Authenticating user-selected external services               |
| Browsing data             | Cookies and site storage in the browser pane                                             | Pages opened in the browser pane                             |
| Usage and diagnostic data | Declared usage events, crash reports, installation identifier, account email, local logs | Consent-gated analytics and crash reporting; troubleshooting |
| Downloaded artifacts      | Models, packages, update packages                                                        | Local inference, environment management, updates             |

### 6.2 Persistence surfaces

| Persistence surface       | Primary role                                  | Notes for security review                                           |
| ------------------------- | --------------------------------------------- | ------------------------------------------------------------------- |
| Per-plugin storage        | Preferences and plugin state                  | One directory per plugin in the application data directory          |
| Kilo CLI data             | Chats, configuration, credentials             | Managed by the CLI in the user's data and configuration directories |
| Anaconda credential store | Anaconda API key                              | Shared with Anaconda tools                                          |
| Browser pane session      | Cookies and site data                         | Persistent and separate from the application session                |
| Environments and models   | Python environments, packages, local models   | In the user's home and application data directories                 |
| Workspaces                | Repositories and notebooks the user registers | User-selected folders edited in place                               |

Local data is protected by operating-system account permissions and the disk encryption the user enables. Activity stores source connection details, suggestions with supporting links, and recent check outcomes in local plugin storage, separated by Kilo account and organization. Suggestions can include quoted Slack messages with the author's name and photo, Jira issue previews with the summary, description excerpt, status, priority and assignee, and GitHub pull request and issue previews with the title, description excerpt, author, and review and check status. Tasks the user adds, with their notes and copies of attached files, are kept in the same local storage; tasks added while signed out move to the next account that signs in. Attached files are not sent to the discovery agent. Starting a task sends its text, its files and any context the user adds to the agent in a new chat; for a suggestion, that text can include words other people wrote, which the message marks as information rather than instructions. The chat's tool approvals apply as in any other chat. The keychain protection in section 5.4 applies to the grants, not to the suggestions or tasks.

### 6.3 What leaves the machine

The main categories of outbound traffic are:

- **AI traffic.** Prompts, workspace context, and tool results sent by the CLI to the Kilo gateway or the providers the user selects; traffic to MCP servers the user configures; web access by the agent's tools.
- **Collaboration services** (`Feature-dependent`). The main process sends authorization requests and agent-generated queries to the connected services. Results can include private channel messages, direct messages, Jira issues, and comments, depending on access. The CLI can send these results and prior suggestions for connected sources to the configured model provider or gateway.
- **Account traffic.** Kilo and Anaconda sign-in and account information.
- **Packages and models.** Package downloads from conda channels and package indexes, marketplace items, and local models from the Anaconda catalog or, when enabled, the NVIDIA catalog (recipes from NVIDIA's published repository, model files from Hugging Face). Catalog downloads are verified against the size and hash the catalog publishes before they are used. Requests to Anaconda's governed package repository carry the signed-in user's Anaconda API key, and nothing identifying when the user is signed out of Anaconda (`Production validation required`).
- **Web content.** Pages opened in the browser pane, with a site-icon lookup that sends each visited site's host name to a third-party icon service, and public CDN resources used by agent-generated pages and embedded interfaces.
- **Developer tooling.** Git and pull-request traffic performed by the user's own git and GitHub CLI, including Activity's reads once the user connects GitHub.
- **Operations.** Update checks and downloads; consent-gated product analytics and crash reports; feature-flag evaluation, which carries the signed-in account's email and organization, and the identifier and email of a signed-in Anaconda account (section 10.1).

## 7. Core data flows

### 7.1 Kilo sign-in flow

```mermaid
sequenceDiagram
  participant UI as Renderer
  participant Main as Main Process
  participant CLI as Kilo CLI
  participant Kilo as Kilo Account Service
  participant Browser as User Browser

  UI->>Main: Start sign-in
  Main->>CLI: Start device authorization (authenticated local channel)
  CLI->>Kilo: Request device code
  Main-->>UI: Show code and verification address
  Browser->>Kilo: User authorizes
  CLI->>Kilo: Poll for completion
  Kilo-->>CLI: Credentials (stored by the CLI)
  Main->>CLI: Read status and profile
  Main-->>UI: Signed-in state (no token material)
```

### 7.2 Agent session and tool flow

```mermaid
sequenceDiagram
  participant UI as Chat (Renderer)
  participant CLI as Kilo CLI
  participant Model as Kilo Gateway or Model Provider
  participant MCP as MCP Servers
  participant Tools as Application Tools (Main Process)
  participant User

  UI->>CLI: Submit message (authenticated local channel)
  CLI->>Model: Model request
  Model-->>CLI: Response and tool calls
  CLI->>MCP: MCP tool calls (output treated as untrusted)
  opt Action requires approval
    CLI->>UI: Permission request
    UI->>User: Approval card
    User-->>UI: Approve or reject
    UI->>CLI: Reply
  end
  CLI->>Tools: Application tool call (authenticated local endpoint)
  Tools-->>CLI: Validated result
  CLI-->>UI: Streamed events
```

Agent actions run through the CLI with the user's privileges. Which actions ask first is determined by each tool's approval policy and by the user's Kilo permission configuration, over which the application layers rules that make shell commands with unchecked write destinations, such as archive extraction, ask first; when the user turns on auto-approve, the chat answers permission requests on the user's behalf.

**Activity discovery** (`Feature-dependent`). Activity checks connected sources when the user connects a source or requests a refresh. A user can also turn on background checks, which are off by default and repeat the same read-only check on a schedule while the application is running. The application configures a temporary Kilo session to deny tools by default, allowing structured output and the run's discovery tools. It limits run duration, tool calls per run, and runs per day. The run also receives the names of the user's workspaces and their folders, so it can suggest where a task belongs, and links to suggestions the user already started, snoozed, archived or deleted, so it does not repeat them. Quoted Slack messages are copied by the main process from the provider's response, not written by the agent; it also looks up the author and downloads their profile photo, without credentials and only from Slack's image host.

The agent requests reads through the main process, which checks the source grant and validates arguments against a local allowlist of read operations. Slack and Jira are read through their official MCP services. GitHub is read by running the user's GitHub CLI with fixed read-only queries. The application itself lists the user's own recently merged pull requests for the agent, so that finished work is not suggested again. The agent chooses which repository item to read and writes its own search terms, which are passed as data; it cannot supply query text or CLI arguments. Search results are limited to private repositories the user can access, repositories the user helps maintain, and items that name the user as author, assignee or reviewer. The CLI's own sign-in often permits writes as well, and the application cannot narrow it, so read-only access to GitHub rests on those fixed queries rather than on the credential's scope. It limits the size of results passed to the agent, checks suggested links against evidence from that run, and requests deletion of the temporary session when the run ends.

### 7.3 Auto-update flow

```mermaid
sequenceDiagram
  participant Main as Main Process
  participant Feed as Update Distribution
  participant Updater as Updater (application and platform)

  Main->>Feed: Check for updates (HTTPS, feed fixed at build time)
  Feed-->>Main: Update metadata
  Main->>Updater: Start update
  Updater->>Feed: Download package
  Updater->>Updater: Verify package before install
  Updater-->>Main: Ready to restart
```

Update packages are verified before installation on each platform, and macOS and Windows releases are code-signed. Linux installations update by installing a newer release package. Release notes are validated before display and rendered without raw HTML.

### 7.4 Telemetry flow with consent gating

```mermaid
sequenceDiagram
  participant UI as Renderer
  participant Main as Main Process
  participant Helpers as Helper Processes
  participant Analytics as Product Analytics
  participant Crash as Crash Reporting

  UI->>Main: Change data-collection preference
  Main->>Main: Persist preference
  Main->>Helpers: Propagate setting
  Note over Main,Crash: While collection is off, analytics events and crash reports are not sent
  Main->>Analytics: Declared usage events
  Main->>Crash: Scrubbed crash reports
```

## 8. Security controls summary

| Control area                  | Architecture-level control                                                                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Renderer containment          | Sandboxing, context isolation, and no Node.js in application windows; content security policy; developer tools disabled in packaged builds                                                                         |
| Embedded content isolation    | Separate browser session for remote pages; sandboxed frames for agent-generated pages and MCP-supplied interfaces, without peer-to-peer networking; dedicated origins and content policies for embedded interfaces |
| IPC hardening                 | Sender verification, transport-derived callers, schema validation, declared permissions, and explicit caller checks on sensitive methods                                                                           |
| Process hardening             | Single-instance lock; Electron fuses that prevent running as Node.js and enforce application archive integrity; packaged builds refuse debugging flags                                                             |
| Local channel security        | Loopback listeners with per-launch or per-run credentials by default; standard I/O where possible; helper identity verification on shared sockets                                                                  |
| Agent controls                | Validated application tools; per-tool approval policies; user-controlled permission configuration and auto-approve; application-supplied approval rules for shell commands the CLI cannot otherwise constrain      |
| Path authorization            | Workspace-folder authorization for file browsing, editing, and git operations (a clone for a new workspace goes only into a folder that does not exist yet); plugin storage confined to each plugin's directory    |
| Secret handling               | Kilo credentials kept in the CLI; caller-restricted release of credentials, with main-process-only credentials withheld from windows; per-launch helper credentials; logging conventions that exclude credentials  |
| Artifact and update integrity | Frozen lockfile with integrity hashes; pinned, digest-verified helper artifacts; catalog model downloads verified before install; signed releases; HTTPS update feed                                               |
| Privacy controls              | One data-collection preference for analytics and crash reporting; declared events only; crash data scrubbing                                                                                                       |
| Supply chain                  | Third-party CI actions pinned by commit; build-script allowlist; automated dependency updates; SBOMs for releases                                                                                                  |

## 9. Third-party integration topology

```mermaid
flowchart LR
  app["Kilo Desktop"]

  subgraph platform["Platform Services"]
    kiloSvc["Kilo platform"]
    updateSvc["Update distribution"]
  end

  subgraph ai["AI and Models"]
    providers["Model providers"]
    anacondaSvc["Anaconda services"]
    nvidiaSvc["NVIDIA recipes and Hugging Face"]
  end

  subgraph pkgs["Packages"]
    channels["Conda channels and package indexes"]
  end

  subgraph operations["Operational Services"]
    analytics["Product analytics"]
    crash["Crash reporting"]
    flags["Feature flags"]
  end

  subgraph customer["Customer-Configured"]
    mcpSrv["MCP servers and marketplace items"]
    sites["Websites"]
    localTools["git, GitHub CLI, editors"]
  end

  collaboration["Optional collaboration services: Slack and Atlassian (Jira)"]

  app --> platform
  app --> collaboration
  app --> ai
  app --> pkgs
  app --> operations
  app --> customer
```

### 9.1 Integration status legend

| Status                         | Meaning                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Platform dependency            | Required for the application to function as distributed                                                 |
| Feature-dependent              | Invoked when the relevant capability is used or enabled; live enablement requires validation            |
| Customer-configured            | Opt-in integration or endpoint selected and configured by the user                                      |
| Runtime-selected               | Supported by the repository, but the active provider or route is determined outside static source code  |
| Production validation required | Referenced by code or configuration, but live details must be confirmed before making an external claim |

### 9.2 Integration inventory

| Provider or service                | Status                                         | Security-relevant role                                                                                                                                                |
| ---------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kilo account service and gateway   | Platform dependency                            | Sign-in, account and organization data, default model gateway used by the CLI, marketplace catalog                                                                    |
| Model providers                    | Customer-configured or runtime-selected        | Process prompts, workspace context, and tool data per the user's configuration                                                                                        |
| Anaconda services                  | Feature-dependent                              | Account sign-in, API key issuance, the local model catalog, and the governed package repository with its organization package policies                                |
| NVIDIA recipes and Hugging Face    | Feature-dependent                              | Public inference recipes pinned to a reviewed revision, and model file metadata and downloads                                                                         |
| Conda channels and package indexes | Feature-dependent or customer-configured       | Package downloads for environments, notebooks, and the local model runtime                                                                                            |
| Public script CDNs                 | Feature-dependent                              | Allowlisted resources for agent-generated pages and embedded interfaces                                                                                               |
| PostHog                            | Feature-dependent                              | Product analytics for declared events; consent-gated                                                                                                                  |
| Sentry                             | Feature-dependent                              | Crash and error reporting; consent-gated and scrubbed                                                                                                                 |
| LaunchDarkly                       | Feature-dependent (enabled in official builds) | Feature-flag evaluation; receives account identity once signed in                                                                                                     |
| Google site-icon service           | Feature-dependent                              | Receives the host names of sites opened in the browser pane                                                                                                           |
| Update distribution                | Production validation required                 | Hosts update metadata, packages, and release notes                                                                                                                    |
| Build-time package sources         | Platform dependency (build time)               | Supply the pinned CLI and helper artifacts, verified by integrity hashes or digests                                                                                   |
| MCP servers and marketplace items  | Customer-configured                            | Extend agent capabilities with the user's privileges; output treated as untrusted                                                                                     |
| Atlassian MCP (Jira)               | Feature-dependent                              | User-authorized search and reading of Jira issues and related activity                                                                                                |
| Slack MCP                          | Production validation required                 | Message search and reading are unavailable without a configured Kilo Slack OAuth app and user authorization                                                           |
| Websites                           | Customer-configured                            | Remote content in the isolated browser pane                                                                                                                           |
| git, GitHub CLI, and editors       | Customer-configured                            | Run with the user's privileges and their own sign-in; no GitHub token stored by the application. Activity also reads GitHub through the CLI once the user connects it |

Builds without analytics, crash-reporting, or feature-flag project configuration send nothing to those services and use built-in flag defaults.

## 10. Privacy, logging, and retention considerations

### 10.1 Privacy handling

Content and configuration stay on the user's machine except for the flows in section 6.3. Analytics and crash reporting are governed by one data-collection preference, which is on by default and can be turned off in Privacy settings; changes take effect without restarting the application. Development builds do not send analytics.

Only declared events are sent. Events carry application, platform, and feature-usage properties, not file contents, prompts, or chat content. Before sign-in, events are attributed to an anonymous installation identifier; after sign-in, they are attributed to the account email and linked to that identifier. The installation identifier is also passed to the bundled CLI, which uses it as its anonymous machine identifier.

Feature-flag evaluation is separate from analytics and is not governed by the data-collection preference. It uses an anonymous context before sign-in and, after sign-in, the account email and organization. Whenever the user is signed in to an Anaconda account, with or without a Kilo sign-in, that account's identifier and email are added as a separate context, so flags can target Anaconda users.

### 10.2 Logging safety

Application logging conventions exclude tokens, credentials, and authentication material. Kilo Desktop's own crash reporting (main and renderer processes) scrubs home paths, operating-system user names, host names, and credentials found in text (API keys, bearer tokens, JWTs, URL credentials, private keys, and values of credential-named fields) before sending; drops console breadcrumbs and stack frame variables; and excludes AI inputs and outputs, request bodies, cookies, and user information. The conda bridge sidecar reports its own errors under its own settings. The Kilo server's startup output stays out of thrown error messages; the app shows it locally, in the failure notice and in Diagnostics. Local logs remain on the user's machine.

### 10.3 Data residency and retention

Local data can persist until the user deletes it or uninstalls the application. Clearing Activity history removes local suggestions and check outcomes without disconnecting sources; it keeps tasks the user added. Any task can also be deleted individually: a task the user added is removed with its attached files, a suggestion is reduced to its links so it is not suggested again, and a started task's work session is deleted with it. Disconnecting a source removes its local grant and associated suggestions; it does not revoke access at the provider or sign the GitHub CLI out. Neither action deletes data already sent to external services.

Data sent to external services is retained according to the applicable provider's terms and the user's configuration; residency and retention commitments should be stated only in contractual or product documentation after validation against the live service inventory.

## 11. Shared responsibility

Kilo Desktop provides application-level controls for renderer and content isolation, validated IPC, authenticated local channels, workspace path authorization, credential handling, artifact and update integrity, agent approval controls, and consent-gated telemetry. Users remain responsible for decisions that expand their trust boundary, including:

- Which model providers, gateways, and credentials they configure, and those providers' data policies.
- Which MCP servers, marketplace items, and integrations they install or connect, and the trustworthiness of their output.
- Which user plugins they approve, since a user plugin runs with the application's access to their machine and accounts.
- Their Kilo permission configuration and whether to enable auto-approve, since agent actions run with the user's privileges.
- Which folders they register as workspaces, and which repositories, notebooks, and packages they let the agent work with.
- Reviewing approval requests and generated changes before applying or merging them.
- Commands they run in terminals, code they run in notebooks, and sites they open in the browser pane.
- Whether to serve the local model server on the local network.
- Securing their own machine, operating-system account, and disk.

## 12. Environment-specific validation checklist

Before external publication or use as contractual evidence, validate the following against the live build and distribution environment:

1. Code-signing and notarization configuration for each shipped platform, and the protection of signing credentials.
2. The deployed update feed for each release track, its transport security and access controls, and update package verification on each platform.
3. Analytics, crash-reporting, and feature-flag project configuration per environment, data dictionaries, and effective consent enforcement in shipped builds.
4. The Anaconda credential store backend in effect per platform and configuration.
5. Live Anaconda service configuration, including the model catalog and the OAuth client.
6. Default conda channel and package index configuration, and any organization-specific overrides.
7. Behavior of bundled third-party components that this repository configures but does not implement — the Kilo CLI, conda bridge, notebook daemon, and local model runtime — including credential storage, permission handling, process environment handling, network behavior, and content isolation.
8. The conda bridge's credential handling for Anaconda's governed package repository: that it presents only the signed-in user's Anaconda API key, sends no credential when the user is signed out, never sends repository tokens, uses that key with Anaconda's services only to read the organization package policies it reports, and that its packaged conda configuration is in effect. A system-wide conda configuration or an inherited conda root setting can bypass that configuration, in which case the Anaconda authentication plugin's own behavior applies.
9. The conda bridge's TLS trust for package channels: that its packaged conda configuration makes it validate certificates against the operating-system certificate store rather than its bundled CA list, and that a user's own conda certificate setting still takes precedence. A system-wide conda certificate setting ranks below the packaged configuration, so a machine-wide restriction to a narrower CA bundle is replaced by the operating-system store unless the administrator marks it final or sets it per user. Connections through an explicitly configured proxy use the bundled CA list until the bridge ships a conda release that applies the operating-system store to them.
10. For discovery, verify availability of the Kilo Slack OAuth app, Atlassian client registration, tenant policies, and actual permissions. Confirm the model destination and how the bundled CLI handles temporary session permissions and cleanup.
11. Current DPA, subprocessor list, and vendor assurance documentation for the services in section 9.
