# User plugins

A user plugin is your own plugin, run by the installed app (Stable or
Preview) from your plugins folder. It is the same kind of plugin as a bundled
one — a `plugin.json`, a main and/or web entry, contracts — loaded from disk
at launch instead of compiled in. The design is decision 89 in
[plugin-architecture.md](../plugin-architecture.md#decision-log).

## Trust

A user plugin runs with the app's own access: its main entry in Electron's
main process (full Node: your files, the network, child processes), its web
entry inside every window, next to the app's own code. Nothing sandboxes it.
So:

- The whole feature sits behind kilo.shell's `user-plugins` feature flag.
  While it's off, Settings → Plugins is hidden and nothing is scanned or
  loaded, whatever was enabled before. Plugins load before LaunchDarkly
  answers, so with LaunchDarkly configured the app uses the flag's last value
  and a change applies from the next launch. A build override
  (`VITE_FEATURE_FLAG_OVERRIDES`), or a build without LaunchDarkly (where the
  flag is its default, off), applies at once.
- User plugins are **off** until you turn them on in **Settings → Plugins**.
- Each plugin runs only once you **approve** it. The app asks in a native
  dialog, showing the plugin's id, version, folder and the digest of its
  files alongside its name, and pins the approval to that digest: change any
  file (a rebuild included) and it asks again.
- The app loads only the exact files you approved, held in memory. In main,
  a plugin can import only its own approved files, Node's built-ins and the
  shared modules below. Windows are served its approved files from the app's
  origin; nothing stops its window code importing other modules the app
  itself serves, since it runs with the app's access anyway.
- Everything applies **from the next launch**; the page offers a restart.
- Settings → Plugins is a user plugin's only switch. Diagnostics lists user
  plugins but can't turn them off: their code is imported before the kernel
  starts, so switching one off there couldn't stop it from running.
- Safe mode (`--safe-mode`) loads no user plugins.
- A plugin whose modules don't finish loading within 3 seconds (in main or
  in a window) is marked failed, so a top-level `await` that never settles
  can't keep the app from opening. Keep module top levels quick: start slow
  work from `register` or `start`, not with a top-level `await`.

## Where plugins live

One folder per plugin in `<userData>/user-plugins/` (Settings → Plugins shows the
path and opens it). A folder may be a symlink to your project, so you can
develop in place: dot entries (`.git`) and `node_modules` are ignored, and
are neither approved nor loadable — **bundle your dependencies**.

```
user-plugins/
└── my-plugin/
    ├── plugin.json
    ├── contracts.js   ← export const definitions = { domainObjects, extensionPoints, entities }
    ├── main.js        ← export default definePlugin({ register(sdk) { … } })
    └── web.js         ← export default definePlugin({ register(sdk) { … } })
```

## Where a plugin's data lives

A user plugin's main entry gets the same storage as a bundled plugin, in
`<userData>/plugins/<plugin id>/`, separate from its code:

- `storage.dir` is that folder;
- `storage.kv({ namespace })` writes `<namespace>.json` in it;
- `sdk.fs` is confined to its `fs/` subfolder.

Never write into the plugin's own folder under `user-plugins/`: its
approval is pinned to those files, so any change there asks for approval
again on the next launch.

The data folder is keyed by the manifest `id`, not the folder name. It isn't
removed when you delete the plugin's folder or replace it with an import, so
a plugin installed later with the same id picks up the old data. Delete
`<userData>/plugins/<plugin id>/` yourself to start fresh.

## Sharing a plugin

Zip the plugin's folder (from inside it, or the folder itself, as Finder's
**Compress** does) and send it. The recipient uses **Import from zip** in
Settings → Plugins: the archive is checked like any plugin (a valid
manifest, built JavaScript entries, no files outside its folder, the same
size limits) and installed in a folder named after its id, or in place of an
installed plugin with the same id once they confirm. Replacing moves the
installed plugin's whole folder — including anything the archive lacks, such
as sources or `.git` — to the system Trash; if it can't be moved there, the
import stops and nothing changes. If a folder with that name already holds
something else, the import is refused rather than replacing it. An imported
plugin always starts **disabled**; the recipient enables it like any other.
Leave out `node_modules`: it isn't loaded.

## The manifest

A v1 manifest, as for any plugin ([README.md](./README.md#the-manifest-pluginjson-v1)), plus:

- `engines["kilo-desktop"]` — **required**: the plugin API versions it works
  with, as a semver range (`"^1.0"`). The app offers `KERNEL_API_VERSION`
  (`1.0.0`) and refuses plugins outside the range.
- `main`, `web`, `contracts` — paths of **built** ES modules (`.js`/`.mjs`),
  relative to the manifest; TypeScript or JSX source is refused. At least one
  of `main` and `web`. `contracts` exports `definitions`; the entries
  default-export a plugin entry. The workspace examples point at source, so
  build one first (`examples/right-panel-plugin` has `build:user-plugin`).

Not allowed: ids under the `kilo.` publisher or a bundled plugin's id, URL
schemes (`permissions.protocols`), embedded hosts, and host permissions
other than `windows`, `dialogs`, `clipboard`, `os` and `notifications`.

These are manifest checks, not a sandbox. They decide what a plugin may
declare and so what the kernel grants it, but a user plugin's main code has
full Node, and its window code shares the window with the app (including
`@kilo-desktop/kernel/web`, which reaches the kernel and other plugins'
sdks). Your approval is the protection, not the permission list.

## Shared modules

Your code runs against the app's own copies of these — keep them external
when you bundle (`external: [...]` in Vite/esbuild/rolldown), never bundle
them:

| Where   | Modules                                                                                                                                                                                                                                                                                                                                                                                            |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Main    | `zod`, `@kilo-desktop/kernel`                                                                                                                                                                                                                                                                                                                                                                      |
| Windows | `react`, `react/jsx-runtime`, `react-dom`, `react-dom/client`, `zod`, `@kilo-desktop/kernel`, `@kilo-desktop/kernel/web`, `@kilo-desktop/ui/lib/utils`, and `@kilo-desktop/ui/components/` `alert`, `badge`, `button`, `card`, `checkbox`, `empty`, `field`, `input`, `item`, `kbd`, `label`, `scroll-area`, `select`, `separator`, `skeleton`, `spinner`, `switch`, `tabs`, `textarea`, `tooltip` |

Anything else (icons, your own libraries) you bundle. The app's Tailwind
classes exist only where the app itself uses them: style your own markup with
your own CSS (load it from `new URL("./web.css", import.meta.url)`), or with
the shared components and the theme's CSS variables.

To contribute to another plugin's extension point, pass `{ id: "<point id>" }`
— the kernel matches points by id — or bundle that plugin's contracts.

## Try it

1. Copy [`examples/user-plugin`](../../examples/user-plugin) into your
   plugins folder.
2. Settings → Plugins → turn on **Allow plugins**, turn on "User
   Hello"'s switch (confirm with **Enable**), then **Restart**.
3. Settings → **User Hello**: the button counts in main and survives a
   restart. The command palette has **User Hello: Count one more**.

## When something goes wrong

Settings → Plugins says why a plugin can't load (its manifest, engine,
permissions, a missing entry) or that loading its code failed. Activation
problems show in the Diagnostics right-sidebar panel (enable it in Settings →
Developer → Diagnostics) like any plugin's, marked user; main's log has the
details.
