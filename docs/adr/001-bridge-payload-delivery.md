# ADR-001: Bridge Payload Delivery

**Status:** Accepted

## Context

An earlier change removed the `CondaService` execa fallback and the Miniconda staging
pipeline. The bridge sidecar is now the sole conda backend. The payload
(Python interpreter + bridge module + manifest) must be present at runtime.

## Decision

The payload is bundled at build time via `@anaconda/desktop-bridge-payload-<os>-<cpu>`
npm packages, staged by `stage-bridge.ts` into
`plugins/environments/resources/bridge/`, and packaged into the app via Electron
Forge `extraResources`.

## Rejected Alternative

Runtime-fetch with version pinning was considered and rejected. It adds download
progress UI, retry logic, offline handling, and signature verification for no
near-term benefit given the original single-platform (darwin-arm64) scope. The
matrix now also includes win32-x64, win32-arm64, and linux-x64. This decision should
be reconsidered if the payload size or platform matrix grows significantly.

## Consequences

- A missing payload is expected to be caught during build/packaging, but the
  app handles it gracefully at runtime: it hides the environments UI, logs the
  absolute paths that were searched, and keeps the `condaRuntime` capability
  alive for headless consumers. It cannot self-heal (no runtime fetch).
- `resolveBridge()` returns a discriminated `BridgeResolutionResult` so callers
  can log searched paths when the payload is not found.
- Staging copies the payload as published, with one interim exception: it adds
  `python/condarc.d/kilo-desktop-ssl-verify.yml` (`ssl_verify: truststore`).
  It belongs in the payload build; staging skips it once a payload sets
  `ssl_verify` itself.
  Running the bridge straight from an unstaged `BRIDGE_PAYLOAD` directory does
  not get it.
- That default changes trust policy for managed machines. User config
  (`~/.condarc`, `CONDARC`, `CONDA_SSL_VERIFY`) still overrides it, but
  system-wide conda config (`C:\ProgramData\conda`, `/etc/conda`) ranks below
  the payload's `condarc.d`. An admin who pinned `ssl_verify` machine-wide to a
  narrow CA bundle gets every root in the OS certificate store instead, with no
  notice. To keep a machine-wide value, mark it final
  (`ssl_verify: /path/to/ca.pem  #!final`), or set it per user or through
  `CONDARC` (a file named `.condarc`, `condarc` or ending in `.yml`/`.yaml`).
