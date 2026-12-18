<div align="center">

# Code SCADA

**Deterministic, Zero-LLM, Zero-Gate Software Architecture DSP & Live Telemetry Console**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20.11-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Core: Zero-LLM](https://img.shields.io/badge/Core-Zero--LLM%20AST-0ea5e9)](#three-hard-guarantees)
[![Tests](https://img.shields.io/badge/Tests-612%20passing-22c55e)](#development)

**English** · [简体中文](./README.zh-CN.md)

[Quick Start](#quick-start) · [Visual Showcase](#visual-showcase) · [CLI](#cli-commands) · [`scada.yaml`](#configuration-scadayaml) · [Agent & MCP](#agent-telemetry--mcp-integration) · [Live Cursors & Hooks](#live-editing-cursors--hook-setup) · [HTTP / WS API](#http--websocket-api)

<br />

<img src="./docs/assets/overview-l1.png" alt="Code SCADA L1 Architecture Overview" width="100%" />

<sub><em>Code SCADA monitoring its own 4-package, 14-layer unidirectional architecture (<code>166 files</code>, <code>14 layers</code>, <code>0 red alerts</code>, <code>0 amber alerts</code>) with ELK orthogonal obstacle-avoidance routing.</em></sub>

</div>

---

## Why Code SCADA

AI coding assistants can modify dozens of files in a single afternoon. Humans rarely have time to inspect every line of every diff, so silent architectural erosion often surfaces weeks later—when untangling circular dependencies or cross-layer shortcuts costs more than writing the feature from scratch.

Existing tools leave distinct gaps:

| Approach | What's Missing |
|---|---|
| **Hand-drawn diagrams** | Drift out of date quickly; unstable node IDs make cross-version diffing impossible |
| **Generic code maps** | Show *"what exists right now"*, not *"what structurally changed"* or *"did this break layer boundaries"* |
| **Architecture CI linters** | Fail builds with text errors, without an interactive visual topology to see *where* or *why* |
| **LLM-generated diagrams / summaries** | Non-deterministic and guessed edges; cannot serve as engineering evidence |

Code SCADA integrates three capabilities into one live console: **readable visual topology + real-time semantic delta + ISA-101 exception lighting**—without blocking your workflow.

---

## Three Hard Guarantees

1. **Zero-LLM Core** — Never calls any LLM API or guesses edges. TypeScript facts come from the native TypeScript Compiler API (`ts.createSourceFile`), Python facts come from a Tree-sitter WASM AST loaded lazily via `@vscode/tree-sitter-wasm` (no CPython process, no Python-version dependency, zero WASM cost for pure-TS repositories), and all delta summaries are rendered from deterministic structural event templates. Snapshots are strictly byte-identical across repeated runs (no timestamps, no projected layers stored inside snapshot facts, POSIX `/` paths, deterministic ascending sorting).
2. **Zero-Gate (Illuminate, Never Block)** — Architecture rules drive visual signals (`red` / `amber`) only. Alerts **never** emit non-zero exit codes or fail `dev`, builds, or CI.
3. **Zero Git Working-Tree Mutation & Zero Repo Writes** — Historical inspection uses a strict read-only Git command allowlist (`git ls-tree` + `git show`) in memory and caches snapshots in a user-level state directory. Never invokes `git checkout`, `git stash`, or `git worktree`, and writes nothing into the target repository.

---

## Core Capabilities

- **Fast Incremental DSP Sampling**: File-level `ts.createSourceFile` AST parsing with automatic upward `tsconfig.json` discovery (stopping at `.git` to avoid picking up unrelated parent configs), explicit `--tsconfig <path>`, single-level `extends`, subtree path rebasing (`stripPrefix`), NodeNext `.js`→`.ts` mapping, `export ... from` re-exports, and accurate `import type` / inline `type` classification. Function-valued `const Foo = () => {}` declarations classify as `function` so `fileKinds` rules catch them reliably. Emits actionable **alias-mismatch diagnostics** in CLI/UI whenever `@/` / `~/` / `#/` imports fall back to external packages without `paths`.
- **Large-Repo Subtree Focus (`--scope`)**: Keep `--root` at your repository root to preserve root `tsconfig` `paths`, and prune sampling down to target subdirectories via repeatable/comma-separated `--scope <dir>` flags or `sampling.include` in `scada.yaml`. Sentinel layers (`_unlayered`, `_root`) are excluded from `layerCycle` checks so partial layer configs in mixed repositories never emit false cycles.
- **ISA-101 Exception-Driven Drill-Down**:
  - **L1 Layer Overview** (default landing view): Keeps healthy layers calm in low-contrast slate; illuminates red alerts, amber notices, and active changes with ELK orthogonal `round-segments` routing and spaced ports.
  - **L2 Display-Tree Compound View**: Click any layer to inspect its files nested under the shared display directory tree with intra-layer file dependencies. The sampling-scope project folder is an invisible frame, never a wrapper block: only its child directories are drawn as nested compound blocks, and files directly under the project folder stay top-level leaves.
  - **L3 File Inspector & Editor Jump**: Click any file to highlight its immediate neighbors/ancestors without resetting your camera zoom, inspect top-level declarations and imports, and jump straight to `file:line` in VS Code / Cursor / IDEA via a decoupled `HostBridge`. In the inspector panel, `red` alerts stay pinned and expanded at the top, `amber` notices collapse cleanly by rule, `largeFile` alerts show exact filenames sorted descending by LOC, and clicking any alert navigates straight to L3.
  - **Full Panorama View**: Toggle **Panorama** (`全景`) to view nested `Display group > Subdirectory > File` containers across the entire repository and pinpoint exact cross-layer edges. Directory containers come from one deterministic display tree shared by L1 anchors, L2, Panorama, and Mermaid; rule-layer colors and alerts remain unchanged. Wrapper blocks are styled by `.kind-dir` branch tone (top-level branches keep six cool hues inherited by descendants) and depth lightness 1..4; alert fills stay on file/rule-layer leaves and only tint wrapper borders.
- **Dual-Channel Telemetry (`Objective DSP` vs. `Subjective Intent`)**: Any external agent or script can push `{ feature, measures, notes?, actor? }` via CLI, HTTP, or MCP. The server binds that claimed intent to the exact `StructuralDelta` observed at that moment and appends a record to `journal.jsonl` in the user-level state directory.
- **Dual Time-Scales**: Watch live uncommitted edits via `fs.watch` + WebSocket push, or compare any local Git commits, tags, and branches right inside the canvas (with MD / JSON report export).
- **Zero-Config Ready + Optional `scada.yaml`**: Runs out of the box on any TypeScript/ESM repository by inferring layers from directory structure and running built-in steady-state checks (runtime cycles & large files). Add `scada.yaml` to enforce custom layers, allowlists, forbidden boundaries, and `fileKinds` rules.
- **Python 3 Static AST (Lazy WASM)**: Enable Python with `--lang python` / `--lang ts,python` (or `sampling.languages` in `scada.yaml`). Python files are parsed entirely in-process by Tree-sitter WASM loaded on demand; pure-TS repositories never load the WASM binary. Supports repeatable `--python-path <dir>`, automatic source-root discovery from `pyproject.toml` (`[tool.pyright]`, `[tool.setuptools.packages.find]`, `[tool.pytest.ini_options]`), `pyrightconfig.json` (`extraPaths` and `executionEnvironments[].extraPaths`), and conventional `src/` layouts including PEP 420 namespace packages. `if TYPE_CHECKING:` imports are classified `typeOnly`; imports inside functions/methods are marked `deferred: true`—they still trigger cross-layer red alerts, but stay out of `noCycles` by default and only join cycle detection when `rules.deferredCycles: true`. Mismatched Python source roots produce actionable diagnostics, and Git history comparison parses Python edges from the historical commit's own `pyproject.toml` / `pyrightconfig.json`, with cache fingerprints isolating `--python-path` / `python.sourceRoots` variants.
- **Thin Electron Desktop Shell (`packages/desktop`, <200 LOC)**: `pnpm desktop` opens a native window with a welcome screen (native folder picker, project type `Auto / TS / Python / Mixed`, Scope, recent projects), then reuses the same local server and web UI. A top-bar capsule hot-switches workspaces without restarting the server; each tab can open a second native `BrowserWindow` via the reserved `onOpenWindow` hook. The shell only injects the generic `window.__CODE_SCADA_HOST__` bridge, so `packages/web` stays free of Electron coupling.
- **Proposal Overlay & What-If Dry-Run (v0.7)**: Describe an architectural change as **data**, not code—six declarative atomic operations (`addFiles`, `removeFiles`, `moveFiles`, `modifyFiles`, `addEdges`, `removeEdges`), where `moveFiles` automatically rewrites both inbound and outbound edges. Code SCADA then applies the proposal to an **in-memory virtual snapshot** and re-runs the full `AlertEngine` **before you touch a single file**, so you see the exact cross-layer violations, new cycles, and cleared alerts it would cause. A patch self-check surfaces hallucinated paths ("file `X` does not exist") instead of silently succeeding. The desktop canvas overlays every planned node/edge in ISA-101 dashed cyan (`plan-add`) / indigo (`plan-modify`, `plan-move`) / rose (`plan-remove`)—and a genuinely red simulated edge stays **solid red and wins over any plan styling**. A right-hand panel adds a **Plan vs. Reality** progress bar (landed / pending / unplanned), per-rule alert diffs, and JSON paste-import. Proposals live in the user-level state directory; the target repository is never written.
- **Deterministic Mermaid (`.mmd`) Export for Cross-AI Review (v0.7)**: Export the architecture as byte-reproducible Mermaid in four granularities—`impact` (seed = changes ∪ alerts ∪ proposed edits, expanded by exactly one hop; the token-efficient default for large repos), `L1` (layer topology), `L2` (one layer's files inside nested display-tree subgraphs plus boundary reference nodes), and `all` (full repository, soft-truncated by priority: planned > red > changed > path order). Subgraphs follow the same nested display tree as the canvas (rule layers stay independent nodes at their anchors); node/subgraph IDs are always generated (`n1…nk`, `sg1…sgm`), so paths containing `end`, `[1]`, or quotes can never break the grammar; labels are escaped; red/plan edges get exact `linkStyle` indices. Each export carries a `%%` header with repo/language/baseline, the delta summary, and the red-alert list—so a reviewing model gets the architectural context, not just a graph. The top-bar `MMD ▾` popover offers live preview, token estimation, one-click ```` ```mermaid ```` copy, and `.mmd` download.
- **Parallel Multi-Workspace Tabs & Native Multi-Window (v0.8)**: One local server hosts up to **8 workspace tabs** (`/api/tabs*`), each with its own independent `activeProposalId` and persisted view level. Every data endpoint and WebSocket stream is tab-scoped (`?tab=<id>`, `/ws?tab=<id>`; `/ws` without `tab` follows the focused tab), with per-tab `state` / `journal` frame filtering and explicit `tabs` broadcasts. Tabs for the same repository are never silently reused or evicted; the ninth tab is rejected with a clear 400. The Electron shell creates a real second native `BrowserWindow` when `POST /api/tabs` carries `openWindow: true`, and tab labels are disambiguated by parent/worktree, branch, and config filename (`buildTabLabel`).
- **Session Isolation & Zero-Preemption Delivery (v0.8)**: MCP `open_workspace` defaults to the local session only—no shared `recent-workspaces.json` write and no desktop focus steal—and returns `sessionId`, `workspaceId`, `attachedTo`, `desktopActiveUnchanged`, and `delivery`. `propose_changes` / `clear_proposal` default to `target="session"`; delivery happens only on explicit `tab:<id>`, `new_tab`, `new_window`, or `standalone`. `POST /api/workspace/open` supports `target: current | new_tab`, `restoreLastProposal`, and tab-scoped operations so parallel agents never fight over the human's focused tab.
- **Standalone Read-Only Observer & HTTP Deep Links (v0.8)**: `code-scada open --independent [--port 0|<n>] [--readonly]` runs an isolated server for one repository, optionally forcing a permanently read-only instance where every non-GET/HEAD request returns `403` (query strings and headers can only lock a writable server, never unlock a read-only one). `code-scada propose --deliver none|new-tab|new-window|independent[:port]` selects explicit delivery. `propose --json` is **summary-first** by default (`id/title/summary/proposal/ops/progress/warnings/virtualAlertsByRule/virtualAlertsTotal/delta/annotations/context/delivery`, no `virtualSnapshot` / `virtualProjection` / `overlay`); pass explicit `--full` / `--include-raw` to recover the legacy raw top-level `{ proposal, evaluation, progress, context, delivery }` including `virtualSnapshot` / `virtualProjection`. In read-only mode the UI disables all writes via a local guard plus the server guard, and the tab bar offers one-click copy of the current read-only HTTP deep link `/?tab=<id>&readonly=1&view=...&layer=...&proposal=...`.
- **Global Proposal Inbox & Restart Recovery (v0.8)**: `GET /api/inbox` aggregates every saved proposal across workspace metadata and currently open tabs—including Agent worktrees that never entered `recent`—grouped by workspace with active/saved state, open tab id, ops counts, and progress only for already-open runtimes (unopened workspaces are never cold-scanned). The inbox drawer supports keyword filtering, one-click new-tab/new-window side-by-side review, and read-only-safe focus switching. Desktop launches persist `desktop-session.json` (never written by exit cleanup) and restore the last tab group with each tab's `activeProposalId` and L1/L2/all view on restart; reopening a workspace with `restoreLastProposal: true` restores its last active proposal and view.
- **Live Collaboration Cursors & Write-Conflict Detection (v0.9)**: A Figma-style GPU-composited overlay shows who is editing what in real time. Each Agent session or human edit holds a unique primary cursor lease; cursors pin to file blocks in L2/Panorama and automatically fold to layer blocks in L1 with an `actor · filename` pill. Concurrent writes to the same file trigger a red `⚡ 冲突` badge and update the top-bar `ActivityToggle` count. Strict performance guardrails keep the overlay on GPU `translate3d` / `opacity` composition: pure in-memory, zero disk writes, on-demand single timers (0 timers / 0 cursor DOM / 0 `cy` viewport listeners / 0 rAF when idle or off), 100 ms trailing-edge frame coalescing, and 0 `AppShell`/`Canvas` re-renders alongside 0 ELK Worker relayouts for both `pan/zoom` and activity frames.
- **Three-Channel Zero-Intrusion Activity Ingest & Watcher Complement Attribution (v0.9)**: The ultra-thin zero-dependency Hook `code-scada-hook` calls `dist/entry/hook-emit.js` directly (only four Node built-in modules; supports CLI flags and generic stdin JSON hook payloads; filters read tools; `code-scada activity --print-hook` prints a ready-to-paste command; errors and the 150 ms hard timeout stay silent with exit 0). The other channels are CLI `code-scada activity` and the seventh MCP tool `report_activity`. Local disk writes not claimed by an Agent or human are attributed by the Watcher to `本地/人工` (Local/Human) outside the 3 s short attribution window; batches of more than 5 files in one change set are suppressed as a write storm.
- **Git Worktree Native Collaboration (v0.10)**: Discovers every sibling Worktree of the current repository using pure `node:fs` (zero `git` child processes; the read-only Git command allowlist is never loosened). The top-bar **`Worktrees ▾`** menu fetches on demand and lists every sibling Worktree and branch; one click opens it in a new tab or new window, automatically maps monorepo subdirectories, and inherits the current tab's `scope` / `configPath` / `tsconfigPath` / `projectType` / `pythonPaths` (in-repo configs rebase to the target Worktree, while shared configs outside the repo stay untouched). The server registry records `gitCommonDir`, so `code-scada-hook` / CLI / MCP activity can reach the main canvas without opening the sibling tab first: the main canvas projects isolated subpath leases as dashed `[branch]`-prefixed cursors (new files are auto-assigned to their layer instead of disappearing, and the projection can be toggled in `Worktrees ▾`) and lights **`⚡ 跨分支冲突`** when the same file is edited in two Worktrees (or in a sibling Worktree and a local save on main). `TabBar` leaf-subscribes to the independent lightweight summary channel (`0 AppShell/Canvas re-renders`) and lights cyan/red breathing dots only for each tab's own local work—cross-branch shadows never light the wrong tab.
- **Explicit `--config` File Hot Reload (v0.10)**: When an explicit config file lives outside the repository—or uses a custom filename—the watcher observes its containing directory (not the inode) and debounces editor atomic-rename saves, then automatically refreshes alerts and layer projections without reopening the workspace.
- **Recent Project Branch Badges & Safe List Management (v0.10.1)**: Every recent project in the welcome page and top-bar switcher resolves and displays its live Git branch (`branchOf`, pure `node:fs`, zero `git` subprocess; `branch` is never persisted in `recent-workspaces.json`) alongside the config filename badge. Non-read-only users can remove a single entry with `×` or clear the entire list from the title bar; both only edit the user-level recent list (never local files or repositories), are rejected locally in read-only mode, and are backed by `DELETE /api/workspace/recent` (`?root=<path>` or `?all=1`, read-only `403`). Recent-list writes use tmp + rename with an `EPERM`/`EBUSY` fallback, and `pnpm test` isolates `CODE_SCADA_STATE_DIR` to a per-run temporary directory via Vitest `globalSetup`.

---

## Visual Showcase

### L2 Directory Compound Grouping & L3 File Inspector

Drilling into `cli-entry` organizes files into clean directory blocks (`(层根)`, `entry`, `entry/commands`, `entry/http`, `entry/mcp`). Selecting `cli.ts` highlights its immediate callers/callees and opens the L3 declaration and dependency inspector on the right without resetting viewport zoom:

<img src="./docs/assets/drilldown-l2-l3.png" alt="Code SCADA L2 Compound View and L3 File Inspector" width="100%" />

### Full Monorepo Panorama (`Layer > Subdirectory > File`)

Two-level nested compound layout across all 4 packages, 14 layers, and 166 source files of Code SCADA itself, with orthogonal obstacle-avoidance bus routing:

<img src="./docs/assets/panorama-all.png" alt="Code SCADA Full Monorepo Panorama" width="100%" />

---

## Architecture

```mermaid
flowchart LR
  subgraph Input["Read-Only Inputs"]
    SRC["Working Tree<br/>(fs.watch)"]
    GIT["Git History<br/>(ls-tree / show)"]
    CFG["scada.yaml<br/>(Optional)"]
    AGT["External Agent / Script<br/>(Intent Push)"]
  end

  subgraph Core["packages/core (Pure DSP Kernel · Zero I/O · Zero LLM)"]
    ADP["TsAdapter<br/>ts.createSourceFile"]
    PY["PythonAdapter<br/>Tree-sitter WASM (lazy)"]
    CAN["Canonicalizer<br/>POSIX + Stable Sort"]
    SNAP["Snapshot<br/>files[] + edges[]"]
    PROJ["LayerProjector<br/>path to layer"]
    DIFF["DiffEngine<br/>StructuralDelta"]
    ALRT["AlertEngine<br/>Lights Only"]
  end

  subgraph Runtime["packages/cli (Local Runtime & Telemetry)"]
    WCH["Watcher + WS"]
    GRD["GitReader + State Cache"]
    SRV["HTTP Server + Static Host"]
    JNL["Journal Store<br/>journal.jsonl"]
    MCP["Thin MCP Stdio"]
  end

  subgraph Web["packages/web (ISA-101 Dashboard)"]
    UI["L1 / L2 / L3 / Panorama<br/>Cytoscape + ELK Worker"]
    HB["HostBridge<br/>vscode:// URI"]
  end

  subgraph Desktop["packages/desktop (<200 LOC Electron Thin Shell)"]
    SHELL["WorkspaceManager + HostBridge<br/>native folder picker / editor jump"]
  end

  SRC --> WCH --> ADP
  GIT --> GRD --> ADP
  SRC --> WCH --> PY
  GIT --> GRD --> PY
  ADP --> CAN --> SNAP
  PY --> CAN
  SNAP --> PROJ
  SNAP --> DIFF
  PROJ --> DIFF
  PROJ --> ALRT
  CFG -.-> PROJ
  CFG -.-> ALRT
  DIFF -->|"Live StructuralDelta"| JNL
  AGT -->|"HTTP / CLI / MCP"| SRV
  AGT -.-> MCP -.-> JNL
  SRV --> JNL
  PROJ --> SRV
  DIFF --> SRV
  ALRT --> SRV
  SRV -->|"HTTP + WS"| UI
  UI -->|"openInEditor"| HB
  SHELL -->|"starts embedded server"| SRV
  SHELL -->|"loads UI"| UI
  HB -.->|"native capabilities"| SHELL
```

---

## Quick Start

> **Note**: Pre-published npm packages are not distributed yet—run directly from source with Node.js `>=20.11` and `pnpm`.

```bash
git clone https://github.com/chinee0/Code_Scada.git
cd Code_Scada
pnpm install
pnpm build

# 0) Optional: register the CLI on your PATH (then `code-scada` works from any directory,
#    any sibling repository, or any git worktree—no hard-coded repo paths)
pnpm --filter @code-scada/cli link --global

# 1) Monitor any local TypeScript project (works zero-config out of the box)
node packages/cli/dist/bin.js dev --root /path/to/your-ts-repo

# 2) Or inspect Code SCADA's own architecture immediately
node packages/cli/dist/bin.js dev --root .

# 3) Or focus on a subtree inside a large monorepo (keeps root tsconfig paths intact)
node packages/cli/dist/bin.js dev --root /path/to/monorepo --scope src/features/your-feature

# 4) Or launch the Electron desktop shell (welcome screen / recent projects / hot switch)
pnpm desktop
pnpm desktop -- --root /path/to/your-repo

# 5) Or take a one-shot, read-only snapshot (no port, no watcher, no browser, always exits 0)
code-scada state --root . --json

# 6) Or open another worktree tab / a standalone read-only observer (v0.8)
code-scada open --root /path/to/other-worktree
code-scada open --root /path/to/repo --independent --readonly
code-scada propose --file plan.json --deliver new-tab   # new-tab | new-window | independent[:port]

# 7) Or print and use the zero-dependency live-edit Hook (v0.9)
code-scada activity --print-hook --root .
code-scada-hook --file /path/to/repo/src/a.ts --phase editing
```

Open **[http://127.0.0.1:6205](http://127.0.0.1:6205)** in your browser. Edit any source file and watch the topology and delta counters update live.

> **Desktop note**: if your terminal inherits `ELECTRON_RUN_AS_NODE=1`, clear it first (`Remove-Item Env:ELECTRON_RUN_AS_NODE` on Windows) so Electron starts as a GUI process rather than Node.

### Python quick start

```bash
# Explicit language selection (auto | ts | python | ts,python)
node packages/cli/dist/bin.js dev --root /path/to/python-repo --lang python

# Mixed repository, with a custom Python import root
node packages/cli/dist/bin.js dev --root /path/to/mixed-repo --lang ts,python --python-path backend
```

`--lang` and `--python-path` are available on `dev`, `diff`, `export`, and `report`. Without `--lang`, Code SCADA honors `sampling.languages` from `scada.yaml`, then auto-detects from repository markers and source extensions.

---

## CLI Commands

```bash
code-scada dev     [--root <dir>] [--lang <auto|ts|python|ts,python>] [--python-path <dir>]... [--scope <dir>]... [--tsconfig <path>] [--port <n>] [--config <path>] [--include-tests] [--no-open] [--mcp]
code-scada state   [--root <dir>] [--scope <dir>]... [--config <path>] [--tsconfig <path>] [--lang ...] [--python-path <dir>]... [--include-tests] [--json]
code-scada diff    <base> [head] [--root <dir>] [--lang ...] [--python-path <dir>]... [--scope <dir>] [--tsconfig <path>] [--json] [--verbose] [--include-tests]
code-scada report  --feature <s> --measures <s> [--notes <s>] [--actor <s>] [--url <url>] [--port <n>] [--root <dir>] [--lang ...] [--python-path <dir>]...
code-scada activity [--file <path>] [--phase editing|saved|idle] [--stage thinking|planning|reading|coding|writing-test|running-test|verifying|blocked|done] [--summary <text>] [--targets <dir1,dir2>] [--session <id>] [--actor <name>] [--kind agent|human] [--root <dir>] [--url <url>] [--print-hook]
code-scada-hook   [--file <path>] [--phase editing|saved|idle] [--session <id>] [--actor <name>] [--kind agent|human] [--root <dir>] [--tool <name>] [--ttl <ms>] [--timeout <ms>]
code-scada propose --file <path|-> [--root <dir>] [--url <url>] [--deliver none|new-tab|new-window|independent[:port]] [--no-activate] [--json] [--full|--include-raw]
code-scada open    [--root <dir>] [--proposal <id|file>] [--new-window] [--independent [--port 0|<n>] [--readonly]] [--no-open] [--json] [--lang ...] [--python-path <dir>]...
                   [--scope <dir>]... [--config <path>] [--tsconfig <path>] [--include-tests]
code-scada export  [--format md|json|mmd] [--out <file>] [--current [--base <ref>]] [--verbose] [--root <dir>] [--lang ...] [--python-path <dir>]...
                   [--level L1|L2|all|impact] [--layer <name>] [--direction LR|TB] [--include-type-only] [--include-external] [--no-header] [--max-nodes <n>]
                   [--proposal active|none|<id>]
code-scada mcp     [--root <dir>] [--scope <dir>]... [--config <path>] [--tsconfig <path>] [--lang ...] [--python-path <dir>]... [--include-tests]
```

- **`dev`**: Starts the recursive file watcher, local HTTP/WS server (default port `6205`), and static dashboard. Pass `--mcp` to run exclusively in MCP stdio mode (no HTTP server).
- **`state`**: One-shot **read-only** full-state snapshot: layer stats, **all existing alerts grouped by rule** (`counts.alertsByRule`), parse **diagnostics**, and the delta summary—then exits. Occupies no port, installs no `fs.watch`, opens no browser. `--json` emits exactly what MCP `get_architecture_state` returns, so a stock alert is never mistaken for "no violations" and an unloaded `tsconfig` alias can never look like a clean repo. Exit code is **always `0`** regardless of alert count.
- **`diff <base> [head]`**: Computes semantic structural delta between two Git refs (or `base` vs. live `workspace` when `head` is omitted) without touching your working tree.
- **`report`**: Records an intent entry. Auto-detects a running `dev` server on the matching `localRoot` (to broadcast over WS) or falls back to appending `journal.jsonl` in the user-level state directory.
- **`activity`**: Reports a live editing lease `{ file, phase, sessionId, actor, kind }` or an Agent work phase `{ stage, summary?, targets?, test?, proposalId? }` (memory-only TTL; thinking/planning may omit `--file`; `done` clears). Stages: `thinking/planning/reading/coding/running/writing-test/running-test/verifying/blocked/done`. Work TTL defaults to 300000 ms, capped at 600000 ms; structure graphs/alerts stay untouched. Supports `--stage`, `--summary`, `--targets`, `--file`, `--phase editing|saved|idle`, `--session`, `--actor`, `--kind agent|human`, `--root`, and `--url`; `--print-hook` prints the ready-to-paste Hook command.
- **`code-scada-hook`**: The global zero-dependency Hook shim that invokes `dist/entry/hook-emit.js` directly. It accepts the same activity flags (plus `--tool`, `--stage`, `--summary`, `--ttl`, `--timeout`) or a generic stdin hook JSON payload; writes to test paths (`*.test.*`, `*.spec.*`, `tests/`, etc.) automatically attach `stage:"writing-test"` with a summary; local errors/timeouts finish silently with exit 0 within the 150 ms timeout. **P1 action trajectory**: default `CODE_SCADA_HOOK_ACTIONS=writes` handles write tools only; set `reads` / `commands` / `all` (or comma lists) to opt into read/search, shell/test-command actions (high-frequency reads/searches stay off by default). Shell commands are summarized **client-side** only: strip leading `KEY=VAL`, keep the executable plus the first non-flag subcommand, drop flags/URLs/credentials/paths; raw commands are never sent.
- **`propose --file <path|->`**: Saves a declarative proposal and **dry-runs it immediately** (reads JSON from a file, or stdin with `-`). By default it persists locally and previews **without preempting the desktop** (zero-preemption session default); explicit `--deliver new-tab | new-window | independent[:port]` pushes to a background tab / new native window / standalone read-only observer, and `--url <url>` remains backward compatible. Prints planned add/modify/remove counts, simulated new red alerts and cycles, patch self-check warnings, and landing progress. `--json` defaults to a compact summary-first object (`id/title/summary/proposal/ops/progress/warnings/virtualAlertsByRule/virtualAlertsTotal/delta/annotations/context/delivery`) with no `virtualSnapshot` / `virtualProjection` / `overlay`; **this default change is a deliberate breaking change**—old consumers reading `evaluation` must explicitly pass `--full` (alias `--include-raw`) with `--json` to recover the complete legacy `{ proposal, evaluation, progress, context, delivery }`. Architecture alerts (even simulated red ones) never change the exit code.
- **`open [--root <dir>] [--proposal <id|file>]`**: Opens a repository (optionally with a proposal id or JSON file) as a background tab in the matching desktop server without changing its focused tab; `--new-window` asks the Electron shell to open the new tab in a separate native window. Without a desktop host it exits with code `2`. `--independent [--port 0|<n>] [--readonly]` starts a standalone observer server inside this process (random port by default; `--readonly` makes every non-GET/HEAD request return `403`), `--no-open` skips the browser, and `--json` prints machine-readable `{ tabId, url, readonlyUrl, ... }`.
- **`export`**: Exports the recorded Journal (`journal.jsonl`), the live workspace delta (`--current`, optionally against `--base <ref>`), or a **deterministic Mermaid diagram** (`--format mmd`). Markdown/JSON reports aggregate `(from, to)` edges into `[value]` / `[type]` / `[value+type]`, omit allowed cross-layer noise unless `--verbose` is passed, and print sampling coverage & touched-layer breakdowns in the header. Mermaid export supports `--level L1|L2|all|impact` (default `L1`), `--layer <name>` for `L2`, `--direction LR|TB`, `--include-type-only`, `--include-external`, `--no-header`, `--max-nodes <n>`, and `--proposal active|none|<id>` to export the proposed world instead of the real one.
- **`mcp`**: Runs the JSON-RPC 2.0 MCP server over `stdin`/`stdout` (all diagnostics strictly write to `stderr`). Omitting `--root` starts in a **zero-scan empty state**, so one long-lived MCP process can serve many projects and git worktrees—the agent calls `open_workspace` to switch.
- **Monorepo Flags (`--scope`, `--tsconfig`)**: Keep `--root` at your project root so `tsconfig` `paths` stay intact and pass `--scope <dir>` (repeatable or comma-separated) to prune sampling to a subtree; use `--tsconfig <path>` to override explicit config lookup (when omitted, Code SCADA searches upward from `--root` and stops at `.git`).
- **Language Flags (`--lang`, `--python-path`)**: `--lang auto|ts|python|ts,python` overrides automatic language detection. `--python-path <dir>` is repeatable/comma-separated and adds Python import roots relative to `--root`; it also participates in Git snapshot cache fingerprints.
- **Exit Codes**: `0` success (always `0` regardless of architecture alerts), `2` invalid arguments / invalid `--root` / `--lang` / `open` without a reachable desktop host, `1` internal runtime error.

### Proposal Response Migration (summary-first)

- **Deliberate CLI breaking change**: `code-scada propose --json` now defaults to the compact summary-first object instead of the legacy full `{ proposal, evaluation, progress, context, delivery }`. Old consumers that read `evaluation` (especially `virtualSnapshot` / `virtualProjection` / `overlay`) must explicitly add `--json --full` (alias `--json --include-raw`) to restore the exact legacy full shape. Evaluation, alerts, cycles, text output, `HTTP /api/proposals*`, and the Web UI are unchanged.
- **MCP contract**: `propose_changes` returns the summary-first response by default and preserves the existing top-level MCP fields (`alertsRaised` / `alertsCleared` / `cyclesAdded` / `cyclesRemoved` string aliases, `activeProposalId`, `pushedTo`, `context`, `delivery`). `includeRaw:true` adds the full `evaluation` (including `virtualSnapshot` / `virtualProjection` / `overlay`, usually hundreds of KB) on top of that **default summary + MCP fields** response—it is **not a return to the old MCP structure** and does not replace any summary field. HTTP `/api/proposals*` still returns the full `evaluation` unchanged.

---

## Configuration (`scada.yaml`)

Place an optional `scada.yaml` at your repository root (see [scada.yaml](./scada.yaml) and [scada.example.yaml](./scada.example.yaml)):

```yaml
layers:
  ui: ['src/ui/']
  session: ['src/session/']
  core: ['src/core/']
  state: ['src/state/']

rules:
  # Allowlist: only listed cross-layer directions are allowed.
  # Same-layer imports are always allowed implicitly.
  allowed:
    - { from: ui, to: [state, core] }
    - { from: session, to: [core, state] }
    - { from: core, to: [state] }

  # Explicit forbidden rules (higher priority than allowed; carry human rationale)
  forbidden:
    - { from: ui, to: [session], reason: 'ui must not import session directly' }

  # Checks file-level runtime import cycles (excludes type-only) and layer cycles
  noCycles: true
  # Include Python function/method-local imports in cycle detection (default false)
  deferredCycles: false

  # Inspects top-level AST declarations without re-reading source files
  # Note: `const fn = () => {}` is classified as `function`, not `const`
  fileKinds:
    - { pattern: 'define_*.ts', allow: [const, function], forbid: [class] }
    - { pattern: 'type_*.ts', allow: [interface, type], forbid: [const, function, class] }

  # Set to true to also trigger red cross-layer alerts for `import type`
  typeOnlyCrossLayer: false

  # Handling for internal files outside configured layers: 'notice' (amber) | 'silent'
  unlayered: notice

steadyState:
  enabled: true
  largeFileLoc: 400
  # largeFileLocByLayer: { ui: 600 }   # Optional per-layer LOC threshold overrides

sampling:
  includeTests: false     # Default excludes *.test.*, *.spec.*, __tests__/, *.min.js, *.bundle.js
  exclude: ['scripts']
  include: []             # Optional subtree prefixes (merged with CLI `--scope` flags)
  languages: ['ts', 'python']  # Optional: ts | python; omitted = --lang / auto detection

python:
  sourceRoots: ['src', 'backend']  # Optional Python import roots (same as --python-path)

# Optional display-only hierarchy (independent from rule layers above).
# Omit this block to derive the tree automatically from sampling scope + directories.
display:
  groups:
    - { name: ui, paths: ['src/features/flow2/ui'] }
    - { name: flow, parent: ui, paths: ['src/features/flow2/ui/flow'] }
    - { name: timeline, parent: ui, paths: ['src/features/flow2/ui/timeline'] }
```

`display.groups` only changes nesting/labels for the canvas and Mermaid export; `layers`, `rules`, alerts, and file colors are untouched. Each group has a unique `name`, an optional `parent` (default top-level), and optional repo-relative directory `paths`. Files match the longest configured prefix and keep auto-generated subdirectory blocks beneath that group; files matching no configured prefix fall back to an automatic directory subtree. `parent` references and cycles are validated by `resolveConfig` (same hot-reload path as the rest of `scada.yaml`). Both automatic sampling roots and configured groups sit under an invisible root frame: the frame is never rendered as a container, so configured top-level groups remain visible wrapper blocks and top-level anchors render directly.

### Conservative Alert Semantics

- Only resolved `confidence: "certain"` internal edges trigger cross-layer alerts; unresolved imports render as dashed lines without alerts.
- External dependencies (`node_modules` / `node:*` / Python stdlib / third-party) never trigger cross-layer alerts.
- Pure type imports (`import type { A }`, `import { type A }`, `export type { A } from`, Python `if TYPE_CHECKING:`) do not trigger cross-layer red alerts or runtime cycle alerts by default.
- Python imports inside functions/methods are `deferred: true`: they **do** trigger cross-layer red alerts, but are excluded from cycle detection unless `rules.deferredCycles: true`.
- Sentinel layers (`_unlayered`, `_root`) are always excluded from `layerCycle` checks so partial layer definitions in large mixed repositories never produce false layer cycles.

### Multi-Worktree Set-and-Forget Configuration

- Keep an independent `scada.yaml` in each Worktree root; layer rules then follow that branch, and `Worktrees ▾` rebases in-repo config paths to the target Worktree automatically.
- If you do not want to commit that local config, add it to `.git/info/exclude` — it takes effect locally without changing `.gitignore` or committing anything. A single shared config file outside the repository is also fully supported: v0.10 watches that explicit `--config` file and automatically hot-reloads alerts and layer projections, including atomic rename saves.

---

## Agent Telemetry & MCP Integration

External coding agents and scripts share the exact same backend binding logic through three entrypoints:

### 1. CLI

```bash
node packages/cli/dist/bin.js report \
  --root /path/to/repo \
  --feature "Add session recovery" \
  --measures "Added 2 helpers in session/ and wired UI trigger" \
  --actor "coding-agent"
```

### 2. HTTP (`POST /api/journal`)

```bash
curl -X POST http://127.0.0.1:6205/api/journal \
  -H "content-type: application/json" \
  -d '{"feature":"Add session recovery","measures":"Updated 3 files in session/","actor":"coding-agent"}'
```

Returns HTTP `201` with the persisted journal entry containing the automatically captured `StructuralDelta`.

### 3. MCP Server (`stdio`)

Configure any MCP-compatible client:

```json
{
  "mcpServers": {
    "code-scada": {
      "command": "code-scada",
      "args": ["mcp"]
    }
  }
}
```

> **One instance, many projects—and zero desktop preemption.** With `--root` omitted, MCP starts in a **zero-scan empty state**, so a single long-lived MCP process can serve multiple projects **and multiple git worktrees** of the same repository. The agent calls `open_workspace` to switch; until it does, every other tool returns a clear `isError` explaining exactly that. By default `open_workspace` stays session-local: it does **not** write the shared `recent-workspaces.json` (`recordRecent` defaults to `false`) and does **not** move the desktop focus; its response includes `sessionId`, `workspaceId`, `attachedTo`, `desktopActiveUnchanged`, and `delivery`. Pass `--root <dir>` (or use `dev --mcp`) to open a repository at startup—switching still works afterwards.

Seven standard tools:

| Tool | Purpose |
|---|---|
| `open_workspace` | Opens/switches the workspace: `root` (required), `projectType?`, `scope?`, `configPath?`, `tsconfigPath?`, `pythonPaths?`, `includeTests?`, `recordRecent?` (default `false`), `actor?`, `display?: none\|new_tab\|new_window` (default `none`). Session-isolated by default; returns `sessionId`, `workspaceId`, `attachedTo`, `desktopActiveUnchanged`, and `delivery`. Invalid paths/config return `isError` **without breaking the previously opened workspace**. |
| `get_architecture_state` | Refreshes from disk and returns compact layer stats, **all existing alerts with per-rule counts (`counts.alertsByRule`)**, parse **`diagnostics`** (unloaded aliases / Python source roots), live `StructuralDelta`, and proposal summary. |
| `report_change` | Binds `{ feature, measures, notes?, actor? }` to the live `StructuralDelta` and appends to `journal.jsonl` in the **user-level state directory** (zero writes into the target repository). |
| `report_activity` | Reports an in-memory work state for this MCP session: editing lease `{ file, phase?, actor?, ttlMs?, tool? }` or long phase `{ stage, summary?, targets?, test?, proposalId?, ttlMs? }`; `file` only binds a file/test file and `stage` may omit `file` (`thinking` / `planning` / `reading` / `coding` / `running` / `writing-test` / `running-test` / `verifying` / `blocked` / `done`; work TTL default 300000 ms, max 600000 ms; `done` clears). Optional `action:{ id?, tool?, status:'running'\|'ok'\|'error'\|'unknown', target?, commandSummary?, durationMs? }` appends to the work-state action trajectory (last 20, upsert by id; never include raw commands/output/credentials). Short-timeout push to matching writable desktop/dev servers, returning `{ ok: true, sessionId, matchedTabs, conflicts }` and staying silent when no server is running. |
| `export_mermaid` | Returns deterministic `.mmd` text: `level`, `layer?`, `direction?`, `includeTypeOnly?`, `includeExternal?`, `includeHeader?`, `maxNodes?`, `proposal?` (`active` / `none` / id). |
| `propose_changes` | Saves a proposal and dry-runs it immediately (`id?`, `title`, `actor?`, `summary?`, `ops`, `mode?: replace\|merge`, `activate?`, `target?: session\|new_tab\|new_window\|standalone\|tab:<id>`, `includeRaw?: boolean` default `false`, default `target=session` = no desktop preemption). **Default response is summary-first**: `id/title/summary/proposal/ops/progress/warnings/virtualAlertsByRule/virtualAlertsTotal/delta/annotations/context/delivery`, plus preserved legacy MCP top-level fields `alertsRaised` / `alertsCleared` / `cyclesAdded` / `cyclesRemoved`, `activeProposalId`, and `pushedTo`; it omits `virtualSnapshot` / `virtualProjection` / `overlay`. Explicit `includeRaw:true` returns **that default summary + MCP fields plus the complete raw `evaluation`** (including `virtualSnapshot` / `virtualProjection` / `overlay`, usually hundreds of KB)—it is **not the old MCP structure** and does not replace summary fields. Explicit delivery targets only deliver when requested. |
| `clear_proposal` | Exits the preview; with `{ id, delete: true }` also deletes the stored proposal. `target?` defaults to `session` (only this session); explicit `target="tab:<id>"` also clears the specified desktop tab. |

---

## Live Editing Cursors & Hook Setup

Live cursors are a pure in-memory overlay (zero disk writes) driven by two signal sources:

| Signal source | Semantics | What you see |
|---|---|---|
| **Active reports** (Hook / native plugin / MCP `report_activity` / CLI `activity`) | One primary lease per session; pre-write `editing` (default TTL 25 s), post-write `saved` (default TTL 6 s), `idle` clears immediately; explicit `ttlMs` is capped at 60 s. | Colored cursor + session/Agent label. Two sessions writing the same file turn red with `⚡ 冲突` and update the top-bar conflict count. |
| **Watcher complement attribution** (zero config) | No Hook required: when a sampled source file in the currently open tab lands on disk, show a green `本地/人工` (Local/Human) cursor for 8 s. Skipped if an Agent or human claimed the file within the last 3 s, or if one batch touches more than 5 files (write-storm suppression). | Green `本地/人工` cursor without any host integration. |

- **Agent work rail**: A live strip at the lower-left of the canvas shows each session's public work phase—`thinking` / `planning` / `reading` / `coding` / `running` / `writing-test` (TEST) / `running-test` / `verifying` / `blocked`—with `actor`, a short `summary`, associated `targets`/test file, and optional `proposalId`. **Action trajectory**: each edit/test/read/search/command appends up to 20 actions to the work state (`id/tool/status/target/commandSummary/durationMs/startedAtMs`); the in-rail “最近 N 步” details list shows per-action glyph (… running / ✓ ok / ✖ error / ? stale unknown), tool/target/safe command summary/duration. Cursors for `writing-test`/`running-test` sessions carry a `TEST` badge; `test:{status:"running|passed|failed",passed?,failed?,total?}` renders progress/pass/fail badges. Test files remain visible in the rail even when not sampled (`includeTests:false`). Work state lives only in the memory `activity` channel; it does not alter structural snapshots, alerts, or file-conflict semantics. `summary` is a short public status explicitly reported by the Agent (SCADA never reads hidden reasoning); `stage:"done"` or TTL expiry removes it. **Measured Windows hook overhead** (Node v24.12.0, built `dist/entry/hook-emit.js`, no active server fast fail-open, default `writes`, 25 runs): min 63 ms / median 69.8 ms / p95 84.1 ms / max 91.6 ms; high-frequency read/search/command capture is off by default and must be explicitly enabled via `CODE_SCADA_HOOK_ACTIONS`.
- **Canvas behavior**: L1 folds each cursor onto its layer block with the pill `actor · filename`; L2 and Panorama pin it to the exact file block. Agent colors are assigned deterministically from `sessionId` across six colors, human/local is green, and concurrent writes to one file are red plus `⚡ 冲突`.
- **Top-bar switch**: `光标` (`ActivityToggle`) toggles the whole overlay (`光标关` when off; `编辑中 N` / `编辑中 N · ⚡ 冲突 M` while active). When off or idle, the overlay holds **0 cursor DOM / 0 `pan/zoom/resize` viewport listeners / 0 rAF / 0 timers**.
- **One-line live check**: with `pnpm desktop` or `code-scada dev` already open on the repo (and `code-scada-hook` on PATH, see below), run:

```bash
code-scada-hook --phase editing --file /path/to/your-repo/src/app.ts --session demo-1 --actor "Agent-A"
```

Run it again with `--session demo-2 --actor "Agent-B"` on the same file to trigger the red conflict badge.

### Mount Hooks in Agent Hosts

Prerequisite: run `pnpm --filter @code-scada/cli link --global` once to expose both `code-scada` and `code-scada-hook` on PATH, or use `code-scada activity --print-hook --root /path/to/your-repo` to print an absolute command that invokes `dist/entry/hook-emit.js` directly (zero external dependencies, bypasses the heavy CLI). The hook accepts `--file`, `--phase editing|saved|idle`, `--session`, `--actor`, `--kind agent|human`, `--root`, `--tool`, `--ttl`, and `--timeout` (default hard timeout 150 ms); errors, bad input, and missing servers stay silent with exit 0.

#### ① Claude Code / Claude-Code-Protocol Hosts (`settings.json` / `hooks.json`)

Add `PreToolUse` and `PostToolUse` commands. `code-scada-hook` reads the generic hook JSON from stdin, filters non-write tools via `/(edit|write|patch|create|replace|str_replace|multiedit)/i`, and maps `Pre*` → `editing`, `Post*` → `saved`. If you did not link the CLI globally, replace `code-scada-hook` with `node /path/to/Code_Scada/packages/cli/dist/entry/hook-emit.js`.

> **P1 action-trajectory switch**: default `CODE_SCADA_HOOK_ACTIONS=writes` keeps only the low-cost write hooks. To see reads/searches/commands/tests, broaden the host matcher to those tools and explicitly set `CODE_SCADA_HOOK_ACTIONS=reads` / `commands` / `all` in the service environment. On Windows every command Hook costs another Node process start (measured 63–92 ms above); keep high-frequency read/search off or use the in-process DSH plugin. Actions pair by host `tool_use_id`; without an id only the post completion event is recorded—no fabricated running→ok pairing.

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write|MultiEdit",
        "hooks": [
          { "type": "command", "command": "code-scada-hook" }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Edit|Write|MultiEdit",
        "hooks": [
          { "type": "command", "command": "code-scada-hook" }
        ]
      }
    ]
  }
}
```

#### ② Gemini CLI (`~/.gemini/settings.json`)

Use `BeforeTool` / `AfterTool` to call `code-scada-hook`, adjusting `matcher` to your write-tool names (for example `write_file|replace|edit_file`). The hook maps `Before*` → `editing`, `After*` → `saved`, and filters read tools via the write-name regex.

```json
{
  "hooks": {
    "BeforeTool": [
      {
        "matcher": "write_file|replace|edit_file",
        "hooks": [
          { "type": "command", "command": "code-scada-hook" }
        ]
      }
    ],
    "AfterTool": [
      {
        "matcher": "write_file|replace|edit_file",
        "hooks": [
          { "type": "command", "command": "code-scada-hook" }
        ]
      }
    ]
  }
}
```

#### ③ DeepSeek Harness / DSH (Recommended: Native Zero-Subprocess Cordis Plugin)

DSH mounts a thin `.mjs` plugin by relative path in the profile's `cordis.patch.yml`. The plugin registers `tools/pre-execute` (fire-and-forget reports `editing`, then synchronously returns `next()` — 0 ms blocking), `tools/result` (reports `saved` on success), and `agent/turn-stopping` (reports `idle` to clear the cursor). It lazily imports `emitActivityOnce` in-process and never starts a subprocess. Place `code-scada-cursor.mjs` beside `cordis.patch.yml` and replace `/path/to/Code_Scada` with your checkout path (adjust `root` if your tools send workspace-relative paths):

```js
import { pathToFileURL } from 'node:url';
const WRITE = /(edit|write|patch|create|replace|str_replace|multiedit)/i;
const KEYS = ['file_path', 'filePath', 'path', 'Path', 'TargetFile', 'target_file'];
const pending = new Map();
let hook;
const load = () => (hook ??= import(pathToFileURL('/path/to/Code_Scada/packages/cli/dist/entry/hook-emit.js').href).then((m) => m.emitActivityOnce));
const fileOf = (args) => KEYS.map((key) => args?.[key]).find((value) => typeof value === 'string' && value.trim()) ?? null;
const send = (phase, file, agent, tool) => {
  if (!file) return;
  void load().then((emit) => emit({
    file, phase, sessionId: `dsh:${agent?.id ?? 'unknown'}`, actor: 'DSH', kind: 'agent',
    root: process.cwd(), ...(tool ? { tool } : {}),
  })).catch(() => {});
};
export const inject = ['tools'];
export function apply(ctx) {
  ctx.on('tools/pre-execute', (exec, next) => {
    const file = WRITE.test(exec.name) ? fileOf(exec.arguments) : null;
    if (file) {
      const id = String(exec.agent?.id ?? 'unknown');
      if (!pending.has(id)) pending.set(id, new Set());
      pending.get(id).add(file);
      send('editing', file, exec.agent, exec.name);
    }
    return next();
  });
  ctx.on('tools/result', (exec, result) => {
    const file = result.isError || !WRITE.test(exec.name) ? null : fileOf(exec.arguments);
    if (file) send('saved', file, exec.agent, exec.name);
  });
  ctx.on('agent/turn-stopping', ({ agent }) => {
    const id = String(agent?.id ?? 'unknown');
    for (const file of pending.get(id) ?? []) send('idle', file, agent);
    pending.delete(id);
  });
}
```

```yaml
- insert:
    - id: code-scada-cursor
      name: ./code-scada-cursor.mjs
```

If `@deepseek-ai/dsh-hooks-claude-code` is already installed, you can also reuse the `hooks.json` from ① directly.

> **P1 note**: the DSH sample above reports only write-file cursors/phases. `emitActivityOnce` now accepts `stage`, `summary`, `routeFile`, and `action:{id,tool,status,target?,commandSummary?,durationMs?}`; to capture reads/searches/commands, have the plugin emit those fields from `tools/pre-execute` / `tools/result` with a stable id kept per invocation in a `WeakMap`, and gate capture with `CODE_SCADA_HOOK_ACTIONS` (`writes` default; `reads`/`commands`/`all` opt-in). This repository does not ship a standalone DSH plugin file; the README sample is the template.

#### ④ Any Script or MCP Client

- **Explicit CLI flags**: `code-scada-hook --phase editing|saved|idle --file <FILE> --session <ID> --actor <NAME> --root <DIR>` (plus optional `--kind agent|human`, `--tool <NAME>`, `--stage <phase>`, `--summary <text>`, `--ttl <MS>`, `--timeout <MS>`). For a fileless work phase call CLI directly: `code-scada activity --stage thinking --summary "Confirm color source" --targets packages/web/src/graph/styles.ts --actor "Agent-A" --session demo-1 --root <DIR>`.
- **MCP tool**: call the seventh MCP tool `report_activity`: for edits pass `{ file, phase?, actor?, ttlMs?, tool? }`; for thinking/tests pass `{ stage:"thinking", summary:"Confirm color source", targets:["..."], proposalId? }` or `{ stage:"writing-test", file:"src/a.test.ts", summary:"Add regression test", test:{status:"failed",passed:11,failed:2} }`, then `{ stage:"done" }` when finished. An already-running MCP process must be restarted once to load the new schema.

### No Cursor? Four-Step Checklist

1. **Directory and tab match**: Code SCADA desktop/dev must have the same directory or git worktree open that the Agent is editing; unopened worktrees are safely ignored.
2. **`--scope` boundary**: if the tab runs with `--scope`, only file nodes inside the scope are on the canvas (Watcher also filters out-of-scope files).
3. **Host hook or MCP active**: without a Hook, only a real disk write flashes the green `本地/人工` cursor for 8 s (and a batch of more than 5 files is storm-suppressed); after adding a Hook or upgrading to v0.9, reload or restart the corresponding host app or MCP process.
4. **Top-bar switch and read-only mode**: make sure the top-bar `光标` button is on, and that the target service is not a `--readonly` instance (read-only instances return `403` for `POST /api/activity`).

---

## HTTP & WebSocket API

All data endpoints accept `?tab=<id>` to address a specific workspace tab; omitting it resolves the currently focused tab, and an unknown tab id returns `404`. When the server itself is read-only, or the request carries `?readonly=1` / `x-scada-readonly: 1`, every non-`GET`/`HEAD` request returns `403 { "error": "只读观察模式禁止修改操作" }` (a read-only server can never be unlocked by query or header).

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/state` | Live `Snapshot`, `LayerProjection`, `Alert[]`, baseline `StructuralDelta`, `diagnostics`, `localRoot`, `editorScheme`, plus `proposals` summaries and `activeProposal` (evaluation + progress); returns `{ "empty": true }` before a workspace is opened |
| `GET` | `/api/workspace` | Active workspace spec + recent workspace list (each item includes a live `branch` field—the current Git branch name or `null`—resolved with pure `node:fs` and never persisted) + `{ activeTabId, tabs, readonly }` (`active: null` in welcome state) |
| `DELETE` | `/api/workspace/recent` | Remove recent projects without touching any local files: `?root=<path>` removes a single entry; `?all=1` clears the whole list; returns `{ recent }` with the remaining enriched entries. Missing both parameters returns `400`; read-only mode returns `403` |
| `POST` | `/api/workspace/open` | Open/switch workspace: `{ root, projectType?, scope?, configPath?, tsconfigPath?, pythonPaths?, includeTests?, target?: current\|new_tab, activateTab?, recordRecent?, restoreLastProposal?, view?, proposal? }`; returns `{ active, activeTabId, tab, tabs, recent, state }` |
| `GET` | `/api/tabs` | `{ activeTabId, tabs, readonly }`; each tab summary includes `tabId`, disambiguated `label`, `root`, `branch`, `configSource`, `activeProposalId`, `active`, `configPath`, `scope`, and persisted `view` |
| `POST` | `/api/tabs` | Create a new tab (same-repo tabs are never reused/evicted; max 8, ninth returns 400): workspace spec fields + `proposal?`, `view?`, `activateTab?`, `recordRecent?`, `restoreLastProposal?`, `openWindow?`; returns `201 { tab, tabs, activeTabId, state, url, readonlyUrl, windowOpened }` |
| `DELETE` | `/api/tabs/:tabId` | Close a tab → `200 { closed, activeTabId, tabs }` (unknown tab `404`) |
| `POST` | `/api/tabs/:tabId/focus` | Focus a tab → `200 { activeTabId, tab, tabs }` (unknown tab `404`) |
| `POST` | `/api/tabs/:tabId/view` | Persist a tab's view: `{ view: "L1"\|"L2"\|"all", layer: string\|null }` (L2 requires a layer) → `200 { tab, tabs }`; invalid `400`, unknown tab `404`, read-only `403` |
| `GET` | `/api/inbox` | Global Proposal Inbox `{ items, workspaceCount }` across workspace metadata and open tabs (including Agent worktrees not in `recent`); items carry workspace/spec fields, `proposalId`, `title`, `actor`, `updatedAt`, op `counts`, `status: active\|saved`, `openTabId`, and runtime `progress` (or `null` for unopened workspaces) |
| `GET` | `/api/git/refs` | Branches, tags, latest 30 commits, and parsed GitHub HTTPS URL (`null` if non-GitHub) |
| `GET` | `/api/git/worktrees?tab=<id>` | On-demand Worktree list for the tab: `{ isRepository, currentWorktreeRoot, subpath, worktrees }`; each entry includes `name`, `worktreeRoot`, `mappedRoot`, `exists`, `branch`, `isMain`, `isCurrent`, `openTabId`, `activeLeases`, `conflicts`, and the complete `inheritedSpec`. Read-only mode is allowed |
| `GET` | `/api/diff?base=<ref>&head=<ref>&includeGraph=1` | In-memory structural diff; `includeGraph=1` attaches head-side `snapshot` / `projection` / `alerts` |
| `GET` | `/api/journal` | List recorded intent + structural delta entries from `journal.jsonl` |
| `POST` | `/api/journal` | Report `{ feature, measures, notes?, actor? }`; server binds current `StructuralDelta` (`201`) |
| `GET` | `/api/activity?tab=<id>` | Memory-only activity snapshot `{ tabId, leases, conflicts, recent, work? }` for the tab (`work` is omitted when no Agent work state exists); each work item may carry `actions` (last 20 trajectory entries); read-only mode is allowed |
| `POST` | `/api/activity` | Report an editing lease `{ sessionId, actor, file, phase, kind?, tool?, root?, ttlMs? }` or a work phase `{ sessionId, actor, stage, summary?, targets?, test?, proposalId?, action?, file?, root?, ttlMs? }` (optionally `?tab=<id>`); `action={id?,tool?,status:'running'|'ok'|'error'|'unknown',target?,commandSummary?,durationMs?}` upserts that session's action trajectory (by id, last 20); resolves target tab(s), returns `{ matchedTabs, conflicts }`; `phase:"idle"` releases the lease and `stage:"done"` clears work state; read-only mode returns `403` |
| `GET` | `/api/export?format=md\|json&scope=journal\|current&base=<ref>` | Download Markdown or JSON report (`content-disposition: attachment`) |
| `GET` | `/api/export?format=mmd&level=L1\|L2\|all\|impact&layer=<name>&proposal=active\|none\|<id>&meta=1` | Download deterministic `.mmd` (`text/plain`, attachment); `meta=1` returns JSON metrics (`code`, node/edge/line counts, `estimatedTokens`, `truncated`) for the live preview |
| `GET` | `/api/proposals` | `{ activeId, proposals }` — proposal summaries (counts + `active`) |
| `POST` | `/api/proposals` | Create/replace a proposal: `{ proposal, activate? }` → `201 { proposal, evaluation, progress, context }` |
| `PATCH` | `/api/proposals/:id` | Incrementally merge `ops` and/or update `title`/`summary` → `200 { proposal, evaluation, progress, context }` |
| `POST` | `/api/proposals/:id/activate` | Activate the what-if preview → `200 { activeId, evaluation, progress }` |
| `POST` | `/api/proposals/deactivate` | Exit the preview → `200 { activeId: null }` |
| `DELETE` | `/api/proposals/:id` | Delete a proposal → `200 { deleted, activeId }` |
| `GET` | `/api/proposals/:id/progress` | Plan vs. Reality landing progress (`landed` / `pending` / `unplanned`) |
| `POST` | `/api/baseline/reset` | Reset the live workspace baseline to the current snapshot |
| `GET` | `/api/health` | Health probe (`{ ok, readonly, tabCount }`) |
| `WS` | `/ws` and `/ws?tab=<id>` | Sends a `tabs` frame (`activeTabId`, `tabs`, `readonly`) then `state` or `empty` for the viewed tab, followed by live updates. `/ws` without `tab` follows the focused tab; a bound tab filters `state`/`journal` frames to that tab, while `tabs` frames broadcast to everyone. `activity` frames (`{ type: "activity", tabId, leases, conflicts, recent }`) are pushed to bound/focused connections; an `empty` frame clears activity. A lightweight `activity-summary` frame (`{ type: "activity-summary", tabs: { [tabId]: { leases, localLeases, crossWorktreeLeases, conflicts, localConflicts, crossWorktreeConflicts } } }`) broadcasts per-tab counts to all clients; newly connected clients receive the current summary when any tab holds leases, and an `empty` frame also clears summaries. If a bound tab is closed the server keeps the binding and only pushes `tabs`; clients fall back to `activeTabId` |

---

## Monorepo Structure & Dogfooding

Code SCADA enforces a strict **four-layer unidirectional architecture** inside `core`, `cli`, and `web` (14 layers total including the thin desktop shell), verified by its own root [scada.yaml](./scada.yaml):

```text
packages/
├── core/     # Pure DSP kernel (zero persistent I/O, zero LLM, zero exit codes)
│   └── src/ { index.ts, model/, extract/, analyze/, delta/ }
├── cli/      # Local runtime host (Watcher, HTTP/WS, in-memory GitReader, Store, MCP)
│   └── src/ { bin.ts, index.ts, entry/, session/, drivers/, shared/ }
├── web/      # ISA-101 React + Cytoscape + ELK Worker UI (decoupled via HostBridge)
│   └── src/ { main.tsx, index.ts, ui/, session/, graph/, drivers/ }
└── desktop/  # <200 LOC Electron thin shell (WorkspaceManager + native multi-window + HostBridge)
    └── src/ { main.ts, preload.cjs, desktop-helpers.ts }
```

Runtime state lives in a user-level state directory (`%LOCALAPPDATA%/code-scada/<repo>-<hash>/` on Windows, `~/.cache/code-scada/<repo>-<hash>/` on macOS/Linux, overridable via `CODE_SCADA_STATE_DIR`)—keeping target repositories completely untouched with no `.gitignore` edits needed:
- `cache/<sha>.json` — Historical commit snapshot cache (validated by `schemaVersion` + sampling fingerprint).
- `journal.jsonl` — Append-only intent + bound delta log.
- `<workspace-id>/workspace-meta.json` — Per-workspace metadata index (`lastActiveProposalId`, `lastView`, config/sampling fields) used by the global inbox and restore; read-only outside state dirs.
- `desktop-session.json` — Desktop tab-group snapshot (`activeIndex`, per-tab spec / `activeProposalId` / `view`), written only by the desktop host and never cleared by exit cleanup.
- `active-servers.json` — Live server registry (desktop / dev / standalone, readonly flag, and held tabs) used for same-repo discovery and delivery.
- Live workspace snapshots are **always recomputed from disk**, never served stale from cache.

---

## Roadmap & Non-Goals

### Status & Roadmap
- **v0.10.1 (Current)**: **Recent Project Branch Badges, Safe Removal/Clear & Vitest State Isolation** — live Git branch enrichment for recent projects (`branchOf`, pure `node:fs`, never persisted), per-row `×` removal and one-click clear backed by `DELETE /api/workspace/recent` with read-only local/server guards and tmp + rename writes, and a Vitest `globalSetup` that isolates `CODE_SCADA_STATE_DIR` to a per-run temporary directory cleaned in `teardown`. Verified by 62 test files / 612 tests and 0 red / 0 amber architecture self-scan alerts.
- **v0.10 (Completed)**: **Git Worktree Native Collaboration & External Config Hot Reload** — pure `node:fs` sibling Worktree discovery (zero `git` subprocess, read-only Git allowlist unchanged), on-demand `Worktrees ▾` switcher with monorepo subpath mapping and `scope/configPath/tsconfigPath/projectType/pythonPaths` inheritance, `gitCommonDir`-routed hook/CLI/MCP projection of dashed `[branch]` cross-Worktree cursors and `⚡ 跨分支冲突` alerts, local-only `TabBar` breathing dots on an independent summary channel (0 `AppShell`/`Canvas` re-renders), and directory-watched explicit `--config` hot reload compatible with atomic saves. Verified by 62 test files / 612 tests and 0 red / 0 amber architecture self-scan alerts.
- **v0.9 (Completed)**: **Live Collaboration Cursors, Write-Conflict Detection & Zero-Dependency Hook** — pure in-memory activity lease kernel (`ActivityTracker` + `ActivityHub`), three zero-intrusion ingest channels (`code-scada-hook` direct to `dist/entry/hook-emit.js`, CLI `code-scada activity`, MCP `report_activity`), Watcher complement attribution (`本地/人工` outside the 3 s attribution window, >5-file storm suppression), GPU-composited cursor overlay with L1 layer folding / L2 file pinning and red `⚡ 冲突` badges, top-bar `ActivityToggle`, and strict ISA-101 zero-noise performance guardrails (0 disk writes, 0 idle DOM/listeners/rAF, 100 ms trailing-edge coalescing, 0 React re-renders and 0 ELK relayouts on activity/pan/zoom). Its activity kernel and Hook remain the foundation for the v0.10 collaboration layer.
- **v0.8 (Completed)**: **Multi-Tab Workspaces, Native Multi-Window & Session Isolation** — one server hosts up to 8 independently-previewed tabs (`/api/tabs*`, all endpoints `?tab=`, `/ws?tab=` per-tab isolation), worktree/branch/config-disambiguated labels, native second `BrowserWindow` on `openWindow:true`, MCP `open_workspace` session isolation with `recordRecent:false` default and `propose_changes` / `clear_proposal` `target="session"` defaults, explicit delivery to `tab:<id>` / `new_tab` / `new_window` / `standalone`. **Read-Only Observer & HTTP Deep Links** — `code-scada open --independent [--port 0|<n>] [--readonly]`, `propose --deliver none|new-tab|new-window|independent[:port]`, self-contained `propose --json` `context`, hard read-only `403` guard, one-click copy of `/?tab=...&readonly=1&view=...&layer=...&proposal=...`. **Global Proposal Inbox & Restart Recovery** — `GET /api/inbox` across workspaces/Agent worktrees with active/saved status, open tab id, progress, one-click new-tab/new-window review; desktop tab-group persistence with per-tab `activeProposalId` and L1/L2/all view restore (`desktop-session.json` never cleared by exit cleanup).
- **v0.7 (Completed)**: **Proposal Overlay & What-If Dry-Run** — six declarative atomic operations, in-memory virtual snapshot + full `AlertEngine` re-run (cross-layer violations, new cycles, cleared alerts), patch self-check warnings, ISA-101 dashed plan overlays (with solid red winning over any plan styling), Plan vs. Reality landing progress, JSON paste-import, and CLI/HTTP/MCP entrypoints (`propose`, `/api/proposals*`, `propose_changes` / `clear_proposal`). **Deterministic Mermaid export** — four granularities (`impact` / `L1` / `L2` / `all`), byte-reproducible output, generated IDs and escaped labels, `%%` architecture/alert header, `linkStyle` exactness, and a top-bar `MMD ▾` preview with token estimation and one-click fenced copy. Plus **`code-scada state`** (one-shot read-only snapshot with `alertsByRule` + `diagnostics`) and **MCP dynamic workspace switching** (`open_workspace`, zero-scan empty start, `pythonPaths`-aware reopening).
- **v0.6 (Completed)**: TypeScript AST + Python 3.12 static AST via lazily loaded Tree-sitter WASM; `--lang` / `--python-path`; `pyproject.toml` / `pyrightconfig.json` / PEP 420 `src/` source-root discovery; `TYPE_CHECKING` and deferred-import semantics; Python-aware Git history diffing with cache isolation; thin Electron desktop shell with welcome picker, recent projects, and top-bar workspace hot switching.
- **M1 (Completed)**: ISA-101 L1/L2/L3/Panorama UI, ELK routing, subtree scope, tsconfig rebasing/alias diagnostics, aggregated edge reports, per-layer large-file thresholds, `fs.watch` + WebSocket telemetry, zero-write user state cache, pure in-memory Git history diffing, HTTP/CLI/MCP telemetry, and MD/JSON export.
- **M2 (Planned)**: Opt-in `TypeChecker` pass for function/class-level `calls`, `inherits`, and `implements`; `git cat-file --batch` for 10k+ file repositories.

### Explicit Non-Goals
- CI blocking gates or non-zero exit codes on architecture alerts
- Approval signing / exception baseline workflows
- LLM-inferred call edges or generated summaries

---

## Development

```bash
pnpm install
pnpm build       # Builds core, web (Vite + clean check), cli, desktop; copies web dist into cli/dist/web
pnpm typecheck   # Type-checks all 4 packages including *.test.ts / *.test.tsx
pnpm test        # Runs Vitest suite (62 files / 612 tests passing; state dir auto-isolated to temp)
pnpm desktop     # Launches the Electron desktop shell
pnpm desktop:dev # Builds everything, then launches the desktop shell
```

---

## License

[MIT](./LICENSE) © 2026 chinee0
