<div align="center">

# Code SCADA

**Deterministic, Zero-LLM, Zero-Gate Software Architecture DSP & Live Telemetry Console**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20.11-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Core: Zero-LLM](https://img.shields.io/badge/Core-Zero--LLM%20AST-0ea5e9)](#three-hard-guarantees)
[![Tests](https://img.shields.io/badge/Tests-405%20passing-22c55e)](#development)

**English** · [简体中文](./README.zh-CN.md)

[Quick Start](#quick-start) · [Visual Showcase](#visual-showcase) · [CLI](#cli-commands) · [`scada.yaml`](#configuration-scadayaml) · [Agent & MCP](#agent-telemetry--mcp-integration) · [HTTP / WS API](#http--websocket-api)

<br />

<img src="./docs/assets/overview-l1.png" alt="Code SCADA L1 Architecture Overview" width="100%" />

<sub><em>Code SCADA monitoring its own 4-package, 14-layer unidirectional architecture (<code>85 files</code>, <code>0 red alerts</code>, <code>0 amber alerts</code>) with ELK orthogonal obstacle-avoidance routing.</em></sub>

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
  - **L2 Subdirectory Compound View**: Click any layer to inspect subdirectory compound blocks and intra-layer file dependencies.
  - **L3 File Inspector & Editor Jump**: Click any file to highlight its immediate neighbors/ancestors without resetting your camera zoom, inspect top-level declarations and imports, and jump straight to `file:line` in VS Code / Cursor / IDEA via a decoupled `HostBridge`. In the inspector panel, `red` alerts stay pinned and expanded at the top, `amber` notices collapse cleanly by rule, `largeFile` alerts show exact filenames sorted descending by LOC, and clicking any alert navigates straight to L3.
  - **Full Panorama View**: Toggle **Panorama** (`全景`) to view nested `Layer > Subdirectory > File` containers across the entire repository and pinpoint exact cross-layer edges.
- **Dual-Channel Telemetry (`Objective DSP` vs. `Subjective Intent`)**: Any external agent or script can push `{ feature, measures, notes?, actor? }` via CLI, HTTP, or MCP. The server binds that claimed intent to the exact `StructuralDelta` observed at that moment and appends a record to `journal.jsonl` in the user-level state directory.
- **Dual Time-Scales**: Watch live uncommitted edits via `fs.watch` + WebSocket push, or compare any local Git commits, tags, and branches right inside the canvas (with MD / JSON report export).
- **Zero-Config Ready + Optional `scada.yaml`**: Runs out of the box on any TypeScript/ESM repository by inferring layers from directory structure and running built-in steady-state checks (runtime cycles & large files). Add `scada.yaml` to enforce custom layers, allowlists, forbidden boundaries, and `fileKinds` rules.
- **Python 3 Static AST (Lazy WASM)**: Enable Python with `--lang python` / `--lang ts,python` (or `sampling.languages` in `scada.yaml`). Python files are parsed entirely in-process by Tree-sitter WASM loaded on demand; pure-TS repositories never load the WASM binary. Supports repeatable `--python-path <dir>`, automatic source-root discovery from `pyproject.toml` (`[tool.pyright]`, `[tool.setuptools.packages.find]`, `[tool.pytest.ini_options]`), `pyrightconfig.json` (`extraPaths` and `executionEnvironments[].extraPaths`), and conventional `src/` layouts including PEP 420 namespace packages. `if TYPE_CHECKING:` imports are classified `typeOnly`; imports inside functions/methods are marked `deferred: true`—they still trigger cross-layer red alerts, but stay out of `noCycles` by default and only join cycle detection when `rules.deferredCycles: true`. Mismatched Python source roots produce actionable diagnostics, and Git history comparison parses Python edges from the historical commit's own `pyproject.toml` / `pyrightconfig.json`, with cache fingerprints isolating `--python-path` / `python.sourceRoots` variants.
- **Thin Electron Desktop Shell (`packages/desktop`, <150 LOC)**: `pnpm desktop` opens a native window with a welcome screen (native folder picker, project type `Auto / TS / Python / Mixed`, Scope, recent projects), then reuses the same local server and web UI. A top-bar capsule hot-switches workspaces without restarting the server. `packages/web` stays free of Electron coupling: the shell only injects the generic `window.__CODE_SCADA_HOST__` bridge.

---

## Visual Showcase

### L2 Directory Compound Grouping & L3 File Inspector

Drilling into `cli-entry` organizes files into clean directory blocks (`(层根)`, `entry`, `entry/commands`, `entry/http`, `entry/mcp`). Selecting `cli.ts` highlights its immediate callers/callees and opens the L3 declaration and dependency inspector on the right without resetting viewport zoom:

<img src="./docs/assets/drilldown-l2-l3.png" alt="Code SCADA L2 Compound View and L3 File Inspector" width="100%" />

### Full Monorepo Panorama (`Layer > Subdirectory > File`)

Two-level nested compound layout across all 4 packages, 14 layers, and 85 source files of Code SCADA itself, with orthogonal obstacle-avoidance bus routing:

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

  subgraph Desktop["packages/desktop (<150 LOC Electron Thin Shell)"]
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

# 1) Monitor any local TypeScript project (works zero-config out of the box)
node packages/cli/dist/bin.js dev --root /path/to/your-ts-repo

# 2) Or inspect Code SCADA's own architecture immediately
node packages/cli/dist/bin.js dev --root .

# 3) Or focus on a subtree inside a large monorepo (keeps root tsconfig paths intact)
node packages/cli/dist/bin.js dev --root /path/to/monorepo --scope src/features/your-feature

# 4) Or launch the Electron desktop shell (welcome screen / recent projects / hot switch)
pnpm desktop
pnpm desktop -- --root /path/to/your-repo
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
code-scada dev    [--root <dir>] [--lang <auto|ts|python|ts,python>] [--python-path <dir>]... [--scope <dir>]... [--tsconfig <path>] [--port <n>] [--config <path>] [--include-tests] [--no-open] [--mcp]
code-scada diff   <base> [head] [--root <dir>] [--lang ...] [--python-path <dir>]... [--scope <dir>] [--tsconfig <path>] [--json] [--verbose] [--include-tests]
code-scada report --feature <s> --measures <s> [--notes <s>] [--actor <s>] [--url <url>] [--port <n>] [--root <dir>] [--lang ...] [--python-path <dir>]...
code-scada export [--format md|json] [--out <file>] [--current [--base <ref>]] [--verbose] [--root <dir>] [--lang ...] [--python-path <dir>]...
code-scada mcp    [--root <dir>] [--lang ...] [--python-path <dir>]...
```

- **`dev`**: Starts the recursive file watcher, local HTTP/WS server (default port `6205`), and static dashboard. Pass `--mcp` to run exclusively in MCP stdio mode (no HTTP server).
- **`diff <base> [head]`**: Computes semantic structural delta between two Git refs (or `base` vs. live `workspace` when `head` is omitted) without touching your working tree.
- **`report`**: Records an intent entry. Auto-detects a running `dev` server on the matching `localRoot` (to broadcast over WS) or falls back to appending `journal.jsonl` in the user-level state directory.
- **`export`**: Exports the recorded Journal (`journal.jsonl`) or live workspace delta (`--current`, optionally against `--base <ref>`) as Markdown or JSON. Reports aggregate `(from, to)` edges into `[value]` / `[type]` / `[value+type]`, omit allowed cross-layer noise unless `--verbose` is passed, and print sampling coverage & touched-layer breakdowns in the header.
- **`mcp`**: Runs the JSON-RPC 2.0 MCP server over `stdin`/`stdout` (all diagnostics strictly write to `stderr`).
- **Monorepo Flags (`--scope`, `--tsconfig`)**: Keep `--root` at your project root so `tsconfig` `paths` stay intact and pass `--scope <dir>` (repeatable or comma-separated) to prune sampling to a subtree; use `--tsconfig <path>` to override explicit config lookup (when omitted, Code SCADA searches upward from `--root` and stops at `.git`).
- **Language Flags (`--lang`, `--python-path`)**: `--lang auto|ts|python|ts,python` overrides automatic language detection. `--python-path <dir>` is repeatable/comma-separated and adds Python import roots relative to `--root`; it also participates in Git snapshot cache fingerprints.
- **Exit Codes**: `0` success (always `0` regardless of architecture alerts), `2` invalid arguments or invalid `--root` / `--lang`, `1` internal runtime error.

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
```

### Conservative Alert Semantics

- Only resolved `confidence: "certain"` internal edges trigger cross-layer alerts; unresolved imports render as dashed lines without alerts.
- External dependencies (`node_modules` / `node:*` / Python stdlib / third-party) never trigger cross-layer alerts.
- Pure type imports (`import type { A }`, `import { type A }`, `export type { A } from`, Python `if TYPE_CHECKING:`) do not trigger cross-layer red alerts or runtime cycle alerts by default.
- Python imports inside functions/methods are `deferred: true`: they **do** trigger cross-layer red alerts, but are excluded from cycle detection unless `rules.deferredCycles: true`.
- Sentinel layers (`_unlayered`, `_root`) are always excluded from `layerCycle` checks so partial layer definitions in large mixed repositories never produce false layer cycles.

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
      "command": "node",
      "args": ["/path/to/Code_Scada/packages/cli/dist/bin.js", "mcp", "--root", "/path/to/your-ts-repo"]
    }
  }
}
```

Exposed MCP tools:
- `get_architecture_state`: Refreshes the workspace snapshot in memory and returns compact layer stats, active alerts, and current `StructuralDelta`.
- `report_change`: Refreshes the snapshot, binds the claimed `{ feature, measures, notes?, actor? }` to the live `StructuralDelta`, and appends to `journal.jsonl` in the user-level state directory.

---

## HTTP & WebSocket API

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/state` | Live `Snapshot`, `LayerProjection`, `Alert[]`, baseline `StructuralDelta`, `diagnostics`, `localRoot`, `editorScheme`; returns `{ "empty": true }` before a workspace is opened |
| `GET` | `/api/workspace` | Active workspace spec + recent workspace list (`active: null` in welcome state) |
| `POST` | `/api/workspace/open` | Open/switch workspace: `{ root, projectType?, scope?, configPath?, tsconfigPath?, includeTests? }`; returns `{ active, recent, state }` |
| `GET` | `/api/git/refs` | Branches, tags, latest 30 commits, and parsed GitHub HTTPS URL (`null` if non-GitHub) |
| `GET` | `/api/diff?base=<ref>&head=<ref>&includeGraph=1` | In-memory structural diff; `includeGraph=1` attaches head-side `snapshot` / `projection` / `alerts` |
| `GET` | `/api/journal` | List recorded intent + structural delta entries from `journal.jsonl` |
| `POST` | `/api/journal` | Report `{ feature, measures, notes?, actor? }`; server binds current `StructuralDelta` (`201`) |
| `GET` | `/api/export?format=md\|json&scope=journal\|current&base=<ref>` | Download Markdown or JSON report (`content-disposition: attachment`) |
| `POST` | `/api/baseline/reset` | Reset the live workspace baseline to the current snapshot |
| `GET` | `/api/health` | Health probe (`{ "ok": true }`) |
| `WS` | `/ws` | Sends full initial state on connect, then pushes live state updates on file changes |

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
└── desktop/  # <150 LOC Electron thin shell (WorkspaceManager + HostBridge only)
    └── src/ { main.ts, preload.cjs, desktop-helpers.ts }
```

Runtime state lives in a user-level state directory (`%LOCALAPPDATA%/code-scada/<repo>-<hash>/` on Windows, `~/.cache/code-scada/<repo>-<hash>/` on macOS/Linux, overridable via `CODE_SCADA_STATE_DIR`)—keeping target repositories completely untouched with no `.gitignore` edits needed:
- `cache/<sha>.json` — Historical commit snapshot cache (validated by `schemaVersion` + sampling fingerprint).
- `journal.jsonl` — Append-only intent + bound delta log.
- Live workspace snapshots are **always recomputed from disk**, never served stale from cache.

---

## Roadmap & Non-Goals

### Status & Roadmap
- **v0.6 (Current)**: TypeScript AST + Python 3.12 static AST via lazily loaded Tree-sitter WASM; `--lang` / `--python-path`; `pyproject.toml` / `pyrightconfig.json` / PEP 420 `src/` source-root discovery; `TYPE_CHECKING` and deferred-import semantics; Python-aware Git history diffing with cache isolation; `<150`-line Electron desktop shell with welcome picker, recent projects, and top-bar workspace hot switching.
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
pnpm test        # Runs Vitest suite (38 files / 405 tests passing)
pnpm desktop     # Launches the Electron desktop shell
pnpm desktop:dev # Builds everything, then launches the desktop shell
```

---

## License

[MIT](./LICENSE) © 2026 chinee0
