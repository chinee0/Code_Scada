<div align="center">

# Code SCADA

**面向开发态的确定性软件结构 DSP 监视台（零 LLM · 零门禁 · 实时拓扑）**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20.11-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Core: Zero-LLM](https://img.shields.io/badge/Core-Zero--LLM%20AST-0ea5e9)](#三条硬红线)
[![Tests](https://img.shields.io/badge/Tests-612%20passing-22c55e)](#本地开发)

[English](./README.md) · **简体中文**

[快速开始](#快速开始) · [实机效果图](#实机效果图) · [CLI 命令](#cli-命令) · [`scada.yaml` 配置](#配置scadayaml可选) · [Agent 与 MCP 上报](#agent-与-mcp-上报接口) · [实时协作光标与 Hook 挂载](#实时协作光标与-hook-挂载) · [HTTP / WS 接口](#http--websocket-接口)

<br />

<img src="./docs/assets/overview-l1.png" alt="Code SCADA L1 层间态势总览" width="100%" />

<sub><em>Code SCADA 正在监视自身四包十四层的单向架构（<code>166 个文件</code> · <code>14 层</code> · <code>0 红灯</code> · <code>0 提示</code>），采用 ELK 正交避障走线。</em></sub>

</div>

---

## 为什么做 Code SCADA

AI 辅助编程一天可以改动几十个文件。开发者很难逐行审完每一份 diff，往往在两三周后才突然发现“项目结构已经歪了”——这时拆解循环依赖与跨层直连的成本，比当初重写功能还要高。

现有工具各自缺一块关键拼图：

| 现有做法 | 缺什么 |
|---|---|
| **手画架构图** | 极易过期；节点编号一变就无法跨版本比较 |
| **通用代码地图** | 只展示“现在长什么样”，不回答“这次改了什么”以及“是否跨层” |
| **架构约束门禁（CI Linter）** | 只报错拦构建，没有可交互拓扑图，看不出红线连在哪 |
| **让模型画图 / 写摘要** | 连线与结论存在幻觉且不可复现，不能作为工程证据 |

Code SCADA 把三件事装进同一个实时控制台：**看得懂的拓扑图 + 只看本次的结构异变 + 异常亮灯告警**——且永远不阻断开发。

---

## 三条硬红线

1. **零 LLM 内核** —— 内核不调用任何大模型接口。TypeScript 事实来自原生 `typescript` Compiler API（`ts.createSourceFile`），Python 事实来自按需懒加载的 Tree-sitter WASM AST（`@vscode/tree-sitter-wasm`）——不启动 CPython 进程、不依赖 Python 版本（兼容定制修改版 CPython），纯 TS 仓库零 WASM 开销。所有人话摘要由确定性结构事件模板生成；同一份代码两次扫描**逐字节相同**（不含时间戳、快照不掺杂投影层、全 POSIX `/` 路径、固定升序）。
2. **零门禁（只亮灯，不拦人）** —— 架构规则仅用于在屏幕上点亮红灯/琥珀提示与高亮边。架构告警**永远不会**产生非零退出码，也不会打断 `dev`、构建或 CI。
3. **绝不触碰 Git 工作区 · 对目标仓库零写入** —— 读历史版本走严格的只读子命令白名单（`git ls-tree` + `git show`），纯内存解析并缓存至用户级状态目录。严禁 `git checkout`、`git stash`、`git worktree`，也不会在被扫描仓库内写入 `.scada/`。

---

## 核心能力

- **毫秒级增量 DSP 采样**：基于 `ts.createSourceFile` 单文件解析与内存缓存，支持从 `--root` 逐级向上自动定位最近的 `tsconfig.json`（遇 `.git` 即停，避免串读外部项目）、`--tsconfig <path>` 显式指定、单层 `extends` 继承与采样根路径重基（`stripPrefix`）；支持 NodeNext `.js`→`.ts` 映射、`export ... from` 重导出、以及 `import type` / 内联 `type` 精准判定；`const Foo = () => {}` 自动归类为 `function`，防止 `fileKinds` 漏报。当缺少 `paths` 导致 `@/`、`~/`、`#/` 导入落入外部包时，会在 CLI 与大屏顶部输出可操作的**别名失配诊断**。
- **大仓子树聚焦（`--scope`）**：千级文件 monorepo 中把 `--root` 留在项目根以完整保住 `tsconfig` `paths` 别名解析，再通过可重复/逗号分隔的 `--scope <dir>` 或配置中的 `sampling.include` 将采样剪枝到目标功能子树；同时哨兵层 `_unlayered` 与 `_root` 永不参与 `layerCycle` 判定，彻底消除局部配置下的混仓假环。
- **ISA-101 异常驱动三级下钻**：
  - **L1 层间态势（默认首屏）**：正常层低对比度沉底，只有红灯、琥珀提示与本次异变高亮；采用 ELK `round-segments` 正交避障折线与端口错开排布。
  - **L2 子目录包裹块子图**：点击任意层展开内部目录包裹块（Compound Nodes）与层内依赖。
  - **L3 文件详情与代码行跳转**：点选文件高亮直接上下游邻居并淡出无关节点（保持缩放视口不跳屏），在右侧查看顶层声明与依赖，点击通过解耦的 `HostBridge` 直跳 VS Code / Cursor / IDEA 的精确 `文件:行`。右侧告警面板中红灯永远置顶全展开，琥珀提示按规则分组折叠，`largeFile` 告警带确切文件名并按行数降序排列，点击任意告警可直跳对应 L3 文件详情。
  - **全景文件图**：一键切换 **全景**，查看 `层 > 子目录 > 文件` 双层嵌套结构及跨层连线。
- **双通道对照台（客观结构异变 vs. 主观意图）**：外部 Agent 或脚本通过 CLI / HTTP / MCP 上报 `{ feature, measures, notes?, actor? }`，服务端在收到请求的同一时刻抓取当前客观 `StructuralDelta`，绑定存入用户级状态目录的 `journal.jsonl`。
- **双时间尺度观测**：`fs.watch` + WebSocket 实时追踪未提交改动；同时可在**版本轴**内直接对比任意 Git commit / tag / branch，把历史结构异变直接渲染到主画布，并支持一键导出 Markdown / JSON 报告。
- **零配置开箱即用 + 可选 `scada.yaml`**：没有配置文件时自动按目录推导分层，并开启内置稳态观测（运行时循环依赖与大文件阈值）；放入 `scada.yaml` 后即可开启自定义分层、跨层白名单/禁区与 `fileKinds` 职责检查。
- **Python 3 静态 AST（WASM 懒加载）**：通过 `--lang python` / `--lang ts,python`（或 `scada.yaml` 的 `sampling.languages`）启用。Python 文件完全在进程内由按需加载的 Tree-sitter WASM 解析，纯 TS 仓库永不加载 WASM 二进制。支持可重复 `--python-path <dir>`、从 `pyproject.toml`（`[tool.pyright]`、`[tool.setuptools.packages.find]`、`[tool.pytest.ini_options]`）与 `pyrightconfig.json`（`extraPaths` 及 `executionEnvironments[].extraPaths`）自动发现源码根，识别常规 `src/` 布局与 PEP 420 命名空间包。`if TYPE_CHECKING:` 内导入判定为 `typeOnly`；函数/类方法体内的导入标记 `deferred: true`——仍会触发跨层红灯，但默认不进入 `noCycles`，仅当 `rules.deferredCycles: true` 时才参与环检测。Python 源码根失配会输出可操作诊断；Git 历史对比使用该 commit 自身的 `pyproject.toml` / `pyrightconfig.json` 解析 Python 边，并以 `--python-path` / `python.sourceRoots` 隔离历史缓存指纹。
- **极薄 Electron 桌面端（`packages/desktop`，<200 行）**：`pnpm desktop` 打开原生窗口，欢迎页提供系统文件夹选择器、项目类型（`Auto / TS / Python / Mixed`）、Scope 与最近项目，并复用同一套本地服务与 Web 大屏。顶栏胶囊可在不重启服务的情况下热切换工作区；每个标签可经预留的 `onOpenWindow` 钩子打开第二个原生 `BrowserWindow`。桌面壳只注入通用 `window.__CODE_SCADA_HOST__` 能力桥，`packages/web` 保持零 Electron 耦合。
- **拟修改蓝图预演与落地对账（v0.7）**：把架构改动写成一**份数据**而不是代码——六类声明式原子操作（`addFiles` / `removeFiles` / `moveFiles` / `modifyFiles` / `addEdges` / `removeEdges`），其中 `moveFiles` 会自动重写上下游的全部入边与出边。Code SCADA 把方案套在**纯内存虚拟快照**上，在你动第一行代码之前就重跑完整的 `AlertEngine`：预演跨层红灯、新环与“将被消除的既有告警”，并对补丁做幻觉自检（“文件 `X` 不存在”直接列出来，不静默成功）。大屏用 ISA-101 虚线叠加：拟增青色、拟改/拟移靛蓝、拟删玫红；**而一条真正违规的拟增边仍是红色粗实线，压过任何 plan 样式**。右侧面板给出 **Plan vs. Reality** 落地进度条（已落地 / 待落码 / 计划外）、按规则的告警差异与 JSON 粘贴导入。方案落在用户级状态目录，目标仓库零写入。
- **确定性 Mermaid（`.mmd`）导出与跨 AI 审阅（v0.7）**：四档粒度导出逐字节可复现的 Mermaid——`impact`（种子 = 异变 ∪ 告警 ∪ 拟修改，向外扩 1 跳，大仓省 Token 的默认档）、`L1`（层间拓扑）、`L2`（单层子目录 + 边界参考节点）、`all`（全量，按“拟修改 > 红灯 > 异变 > 路径序”软截断）。节点与子图 ID 一律自动生成（`n1…nk`、`sg1…sgm`），因此含 `end`、`[1]`、引号的路径永远炸不了语法；标签统一转义；红灯/拟增边带精确 `linkStyle` 索引。每次导出都带 `%%` 头注释（仓名/语言/基线 + 异变摘要 + 红灯清单），让审阅模型拿到的是架构上下文而不是一张裸图。顶栏 `MMD ▾` 提供实时预览、Token 估算、一键复制带 ```` ```mermaid ```` 围栏的文本与 `.mmd` 下载。
- **多工作区并行标签与原生多窗口（v0.8）**：单服务最多同时托管 **8 个工作区标签**（`/api/tabs*`），每个标签各自独立保存 `activeProposalId` 与视图层级。全部数据端点与 WebSocket 流按标签隔离（`?tab=<id>`、`/ws?tab=<id>`；省略 `tab` 的 `/ws` 跟随当前焦点标签），`state` / `journal` 帧只推给绑定该标签的客户端，`tabs` 帧广播全体。同仓标签不会静默复用或淘汰，第 9 个标签返回明确 400；Electron 桌面壳在 `POST /api/tabs` 带 `openWindow: true` 时创建真正的第二个原生 `BrowserWindow`；标签名按父目录/worktree、分支与配置文件名去歧义（`buildTabLabel`）。
- **会话隔离与零抢占显式投送（v0.8）**：MCP `open_workspace` 默认只打开本地会话——不写共享 `recent-workspaces.json`、不抢桌面焦点——并返回 `sessionId`、`workspaceId`、`attachedTo`、`desktopActiveUnchanged` 与 `delivery`。`propose_changes` / `clear_proposal` 默认 `target="session"`，只有显式指定 `tab:<id>`、`new_tab`、`new_window` 或 `standalone` 才投送。`POST /api/workspace/open` 支持 `target: current | new_tab`、`restoreLastProposal` 与按标签操作，多个 Agent 并行时不会互相抢人正在看的焦点标签。
- **独立只读观察与 HTTP 深链（v0.8）**：`code-scada open --independent [--port 0|<n>] [--readonly]` 为本仓启动隔离服务；`--readonly` 让服务端除 GET/HEAD 外全部返回 `403`（查询串与请求头只能给可写服务加锁，永远无法解除服务端只读）。`code-scada propose --deliver none|new-tab|new-window|independent[:port]` 显式选择投送目标；`propose --json` 默认输出 **summary-first** 紧凑摘要（`id/title/summary/proposal/ops/progress/warnings/virtualAlertsByRule/virtualAlertsTotal/delta/annotations/context/delivery`），不含 `virtualSnapshot` / `virtualProjection` / `overlay`；显式加 `--full`（等价别名 `--include-raw`）才返回旧版完整 `{ proposal, evaluation, progress, context, delivery }`。只读模式下前端同时以本地守卫 + 服务端守卫禁用全部写操作，标签栏提供一键复制当前只读 HTTP 深链 `/?tab=<id>&readonly=1&view=...&layer=...&proposal=...`。
- **全局 Proposal Inbox 与重启恢复（v0.8）**：`GET /api/inbox` 跨 `workspace-meta` 与当前打开的标签汇总全部已保存方案（含从未进入 `recent` 的 Agent worktree），按工作区分组展示 active/saved 状态、已打开标签 id、ops 计数；仅对已打开 runtime 计算 progress（未打开工作区绝不冷扫磁盘）。收件箱抽屉支持关键字过滤与一键新标签/新窗口并排审阅，只读模式下可安全切到已打开标签。桌面端启动会持久化 `desktop-session.json`（退出清理绝不写盘），重启后自动恢复上次标签组与各标签的 `activeProposalId` 及 L1/L2/all 视图；`restoreLastProposal: true` 重开仓库也会恢复其上次激活方案与视图。
- **实时协作光标与写冲突检测（v0.9）**：Figma 风格 GPU 合成叠加层实时展示“谁在编辑什么”。每个 Agent 会话 / 人工编辑持唯一主光标租约；L2 / 全景贴文件块，L1 自动折叠到层块并显示 `actor · filename`；同文件并发写自动触发红色 `⚡ 冲突` 徽标并更新顶栏 `ActivityToggle` 计数。严格性能护栏：纯内存零磁盘、按需单定时器（空闲或关闭时 0 定时器 / 0 光标 DOM / 0 `cy` 视口监听 / 0 rAF）、100ms 尾沿合批、GPU `translate3d` / `opacity` 合成（`pan/zoom` 与活动帧 0 `AppShell`/`Canvas` 重渲染、0 ELK Worker 重排）。
- **三通道零侵入接入 + Watcher 补集归因（v0.9）**：极薄零依赖 Hook `code-scada-hook` 直连 `dist/entry/hook-emit.js`（只依赖 4 个 Node 内置模块，支持 CLI 参数与通用 stdin JSON 模式、自动过滤读工具、`code-scada activity --print-hook` 一键打印命令、异常 / 超时 150ms 静默 exit 0）；CLI `code-scada activity`；MCP 第 7 个工具 `report_activity`。未被 Agent / 人工认领的本地磁盘写入由 Watcher 在 3s 短期归属窗外自动归因为 `本地/人工`，单批 >5 文件自动风暴抑制。
- **Git Worktree 原生协同（v0.10）**：纯 `node:fs` 发现同仓库全部兄弟 Worktree（零 `git` 子进程，绝不松动只读 Git 命令白名单）。顶栏 **`Worktrees ▾`** 按需拉取并列出所有兄弟 Worktree 与分支，点击一键新标签 / 新窗口打开——自动映射 monorepo 子目录，并继承当前标签的 `scope` / `configPath` / `tsconfigPath` / `projectType` / `pythonPaths`（仓内配置自动重基到目标 Worktree，仓外共享配置原样保留）。注册表登记 `gitCommonDir`，`code-scada-hook` / CLI / MCP 无需先打开兄弟标签即可投送到主线：主线画布按子路径隔离投出带 `[branch]` 前缀的虚线光标（新文件按层规则自动归层不隐身，可在 `Worktrees ▾` 中一键开关）；同文件在两个不同 Worktree（或兄弟 Worktree + 主线本地保存）同时编辑时直接亮出 **`⚡ 跨分支冲突`**。`TabBar` 叶子订阅独立轻量摘要通道（`0 AppShell/Canvas 重渲染`），仅按各标签自身本工作区实干点亮青 / 红呼吸点，绝不被跨分支影子误亮。
- **显式 `--config` 配置文件热重载（v0.10）**：无论配置文件位于仓库外还是自定义文件名，监听其所在目录以兼容编辑器原子重命名保存，命中文件名并去抖后自动刷新告警与层投影，无需重新选仓。
- **最近项目分支徽标与清单管理（v0.10.1）**：欢迎页与顶栏切换器里的每个最近项目实时解析并显示当前 Git 分支（`branchOf`，纯 `node:fs`、零 `git` 子进程；`branch` 不写入 `recent-workspaces.json`），与配置文件名徽标并列区分。非只读时可用每行 `×` 移除单条、标题栏「清空」一键清空；两者只修改用户级最近项目清单，不删除本地文件或仓库，只读模式在本地直接拒绝，并由 `DELETE /api/workspace/recent`（`?root=<path>` / `?all=1`，只读 `403`）提供后端支持。清单写盘采用临时文件 + rename（`EPERM`/`EBUSY` 回退直写并清理 tmp）；`pnpm test` 通过 Vitest `globalSetup` 将 `CODE_SCADA_STATE_DIR` 隔离到每次运行的临时目录并在 `teardown` 清理。

---

## 实机效果图

### L2 目录包裹块与 L3 文件详情跳转

点入 `cli-entry` 后自动按真实子目录分组（`（层根）`、`entry`、`entry/commands`、`entry/http`、`entry/mcp`）；点选 `cli.ts` 后仅保留自身与直接上下游明亮、视口保持不动，右侧面板列出顶层声明（可直跳行号）与依赖明细：

<img src="./docs/assets/drilldown-l2-l3.png" alt="Code SCADA L2 目录包裹块与 L3 文件详情" width="100%" />

### 仓库全景双层嵌套图（`层 > 子目录 > 文件`）

Code SCADA 自扫本仓库全部 4 个包、14 个架构层、166 个源码文件的全景拓扑图，外绕避障走线清晰、0 告警：

<img src="./docs/assets/panorama-all.png" alt="Code SCADA 仓库全景架构图" width="100%" />

---

## 架构概览

```mermaid
flowchart LR
  subgraph Input["只读输入源"]
    SRC["工作区源码<br/>(fs.watch)"]
    GIT["Git 历史<br/>(ls-tree / show)"]
    CFG["scada.yaml<br/>(可选)"]
    AGT["外部 Agent / 脚本<br/>(意图上报)"]
  end

  subgraph Core["packages/core (纯函数 DSP 内核 · 零 I/O · 零 LLM)"]
    ADP["TsAdapter<br/>ts.createSourceFile"]
    PY["PythonAdapter<br/>Tree-sitter WASM (懒加载)"]
    CAN["Canonicalizer<br/>POSIX + 固定排序"]
    SNAP["Snapshot<br/>files[] + edges[]"]
    PROJ["LayerProjector<br/>path 到 layer"]
    DIFF["DiffEngine<br/>StructuralDelta"]
    ALRT["AlertEngine<br/>只亮灯不阻断"]
  end

  subgraph Runtime["packages/cli (本地运行时与遥测宿主)"]
    WCH["Watcher + WS"]
    GRD["GitReader + 用户级缓存"]
    SRV["HTTP 服务 + 静态托管"]
    JNL["Journal 存储<br/>journal.jsonl"]
    MCP["极薄 MCP Stdio"]
  end

  subgraph Web["packages/web (ISA-101 大屏)"]
    UI["L1 / L2 / L3 / 全景<br/>Cytoscape + ELK Worker"]
    HB["HostBridge<br/>vscode:// URI"]
  end

  subgraph Desktop["packages/desktop (<200 行 Electron 薄壳)"]
    SHELL["WorkspaceManager + HostBridge<br/>原生选目录 / 编辑器跳转"]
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
  DIFF -->|"当刻 StructuralDelta"| JNL
  AGT -->|"HTTP / CLI / MCP"| SRV
  AGT -.-> MCP -.-> JNL
  SRV --> JNL
  PROJ --> SRV
  DIFF --> SRV
  ALRT --> SRV
  SRV -->|"HTTP + WS"| UI
  UI -->|"openInEditor"| HB
  SHELL -->|"启动内嵌服务"| SRV
  SHELL -->|"载入大屏"| UI
  HB -.->|"原生能力"| SHELL
```

---

## 快速开始

> **说明**：当前尚未发布独立 npm 包，请直接从源码构建运行（需 Node.js `>=20.11` 与 `pnpm`）。

```bash
git clone https://github.com/chinee0/Code_Scada.git
cd Code_Scada
pnpm install
pnpm build

# 0) 可选：把 CLI 注册进 PATH（之后在任意目录、任意兄弟仓库、任意 git worktree 里
#    直接敲 `code-scada`，不必再硬编码仓库路径）
pnpm --filter @code-scada/cli link --global

# 1) 监视任意本地 TypeScript 仓库（零配置即可启动）
node packages/cli/dist/bin.js dev --root /path/to/your-ts-repo

# 2) 或直接查看 Code SCADA 本仓库自身架构
node packages/cli/dist/bin.js dev --root .

# 3) 或在大仓中开启子树聚焦（--root 保住仓根 tsconfig 别名，--scope 限定采样子树）
node packages/cli/dist/bin.js dev --root /path/to/monorepo --scope src/features/your-feature

# 4) 或启动 Electron 桌面端（欢迎选仓 / 最近项目 / 热切换）
pnpm desktop
pnpm desktop -- --root /path/to/your-repo

# 5) 或取一次只读快照（不占端口、不挂监听、不弹浏览器，退出码恒为 0）
code-scada state --root . --json

# 6) 或打开另一个 worktree 标签 / 独立只读观察服务（v0.8）
code-scada open --root /path/to/other-worktree
code-scada open --root /path/to/repo --independent --readonly
code-scada propose --file plan.json --deliver new-tab   # new-tab | new-window | independent[:port]

# 7) 或打印并使用零依赖实时编辑 Hook（v0.9）
code-scada activity --print-hook --root .
code-scada-hook --file /path/to/repo/src/a.ts --phase editing
```

浏览器打开 **[http://127.0.0.1:6205](http://127.0.0.1:6205)**，修改并保存任意源码文件即可看到大屏与计数器实时刷新。

> **桌面端提示**：若终端继承了 `ELECTRON_RUN_AS_NODE=1`，请先执行 `Remove-Item Env:ELECTRON_RUN_AS_NODE`（Windows），否则 Electron 会以 Node 模式启动而不是 GUI。

### Python 快速开始

```bash
# 显式选择语言（auto | ts | python | ts,python）
node packages/cli/dist/bin.js dev --root /path/to/python-repo --lang python

# 混合仓 + 自定义 Python 源码根
node packages/cli/dist/bin.js dev --root /path/to/mixed-repo --lang ts,python --python-path backend
```

`dev` / `diff` / `export` / `report` 均支持 `--lang` 与 `--python-path`。不传 `--lang` 时，优先读取 `scada.yaml` 的 `sampling.languages`，再按仓库标记与源码扩展名自动探测。

---

## CLI 命令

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

- **`dev`**：启动目录监听、本地 HTTP/WS 服务（默认端口 `6205`）与静态前端托管；传 `--mcp` 时只跑 MCP stdio，不起 HTTP。
- **`state`**：一次性**只读**全量态快照：打印层态势、**全部存量告警（按规则分项 `counts.alertsByRule`）**、解析**诊断**与异变摘要后立即退出。不占端口、不挂 `fs.watch`、不弹浏览器。`--json` 的输出与 MCP `get_architecture_state` **同源**——存量红灯不会被误当成“本次异变”，`tsconfig` 别名没加载也绝不会伪装成干净仓库。无论告警多少，退出码**恒为 `0`**。
- **`diff <base> [head]`**：纯内存对比两个 Git ref（省略 `head` 时与当前工作区对比），完全不碰工作区文件。
- **`report`**：上报主观意图；自动探测匹配同仓库 `localRoot` 的运行中 `dev` 服务（触发大屏实时推送），未检测到则直接写用户级状态目录的 `journal.jsonl`。
- **`activity`**：向匹配的可写 desktop/dev 服务上报实时编辑租约 `{ file, phase, sessionId, actor, kind }`，或上报 Agent 工作阶段 `{ stage, summary?, targets?, test?, proposalId? }`（纯内存 TTL；思考/规划等可只带 `--stage` 不带 `--file`，`done` 清除工作状态）。阶段含 `thinking/planning/reading/coding/running/writing-test/running-test/verifying/blocked/done`；默认 TTL 300000ms、上限 600000ms；仍不改结构图/告警。`--print-hook` 打印可直接粘贴的 `node dist/entry/hook-emit.js` Hook 命令，`--url` 直推指定服务。支持 `--file`、`--phase editing|saved|idle`、`--stage`、`--summary`、`--targets`、`--session`、`--actor`、`--kind agent|human`、`--root`、`--url`。
- **`code-scada-hook`**：全局零依赖 Hook 垫片，直接调用 `dist/entry/hook-emit.js`；支持上述活动参数（另含 `--tool`、`--stage`、`--summary`、`--ttl`、`--timeout`）或通用 stdin Hook JSON；写入 `*.test.*` / `*.spec.*` / `tests/` 等测试文件时自动附加 `stage:"writing-test"` 与摘要；异常 / 超时在 150ms 硬超时内静默 exit 0。**P1 动作轨迹**：默认 `CODE_SCADA_HOOK_ACTIONS=writes` 只处理写工具；显式设 `reads` / `commands` / `all`（或逗号组合）才采读/搜、shell/测试命令动作（高频读/搜默认关闭）。shell 命令仅在**客户端**计算安全摘要：剥离前置 `KEY=VAL`，只留可执行程序 + 首个非 flag 子命令，flag/URL/凭据/路径全部丢弃，原始命令不发后端。
- **`propose --file <path|->`**：保存一份声明式方案并**立即预演**（JSON 从文件读，`-` 表示 stdin）。默认只本地落盘并预演、**不抢占桌面端**（会话零抢占默认）；显式 `--deliver new-tab | new-window | independent[:port]` 才投送到后台新标签 / 新原生窗口 / 独立只读观察服务，`--url <url>` 保持向后兼容。打印拟增/改/删数量、**预演新增红灯与新环**、补丁幻觉自检警告与落地进度；`--json` 默认输出紧凑 summary-first 对象（`id/title/summary/proposal/ops/progress/warnings/virtualAlertsByRule/virtualAlertsTotal/delta/annotations/context/delivery`），不含 `virtualSnapshot` / `virtualProjection` / `overlay`；**这是对旧版全量 `--json` 默认输出的故意 breaking change**，旧消费方需显式加 `--full`（等价别名 `--include-raw`）才能取回完整旧结构 `{ proposal, evaluation, progress, context, delivery }`。预演红灯再多也不改退出码（零门禁）。
- **`open [--root <dir>] [--proposal <id|file>]`**：把仓库（可带方案 id 或方案 JSON 文件）打开到匹配桌面端的后台新标签，不改变其当前焦点标签；`--new-window` 让 Electron 壳把新标签放到独立原生窗口。没有可达桌面端时退出码为 `2`。`--independent [--port 0|<n>] [--readonly]` 在本进程起独立观察服务（默认随机端口；`--readonly` 使所有非 GET/HEAD 请求返回 `403`），`--no-open` 不自动打开浏览器，`--json` 输出机器可读 `{ tabId, url, readonlyUrl, ... }`。
- **`export`**：导出 Journal 历史记录、当刻异变（`--current`，可配 `--base <ref>`），或**确定性 Mermaid 图**（`--format mmd`）。Markdown/JSON 报告默认按 `(from, to)` 聚合为 `[value]` / `[type]` / `[value+type]` 并省去合法跨层噪声，传 `--verbose` 恢复跨层明细，头部附带采样边界与触及层分布。Mermaid 支持 `--level L1|L2|all|impact`（默认 `L1`）、`--layer <name>`（`L2` 必填）、`--direction LR|TB`、`--include-type-only`、`--include-external`、`--no-header`、`--max-nodes <n>`，以及 `--proposal active|none|<id>` 导出预演世界而非真实世界。
- **`mcp`**：以 MCP stdio 服务运行（诊断日志全部走 `stderr`，`stdout` 只输出 JSON-RPC 帧）。省略 `--root` 时是**零扫描空态启动**，因此一个长驻 MCP 进程可同时服务多个项目与多个 git worktree——由 Agent 调用 `open_workspace` 切仓。
- **大仓用法（`--scope` / `--tsconfig`）**：将 `--root` 指向项目根（保住 `tsconfig` 的 `paths`），再配合 `--scope <dir>`（可重复或逗号分隔）将采样限定到目标子树；如需指定特定配置文件可传 `--tsconfig <path>`（都不传时从 `--root` 向上查找并在 `.git` 处停止）。
- **语言参数（`--lang` / `--python-path`）**：`--lang auto|ts|python|ts,python` 覆盖自动语言探测；`--python-path <dir>` 可重复或逗号分隔，用于追加相对 `--root` 的 Python 导入根，并参与 Git 快照缓存指纹隔离。
- **退出码**：`0` 成功（无论存在多少架构告警）、`2` 参数 / `--root` / `--lang` 错误或 `open` 找不到可达桌面端、`1` 内部异常。

### `propose` 返回体迁移说明（summary-first）

- **CLI 故意 breaking**：`code-scada propose --json` 的默认返回值已从旧版完整 `{ proposal, evaluation, progress, context, delivery }` 收口为紧凑摘要；直接读取 `evaluation`（尤其 `virtualSnapshot` / `virtualProjection` / `overlay`）的旧消费方，必须在命令中显式加 `--json --full`（别名 `--json --include-raw`）才能恢复旧完整结构。评估、告警、环、文本输出、`HTTP /api/proposals*` 与 Web UI 均未改。
- **MCP 契约**：`propose_changes` 默认返回 summary-first 摘要，并保留既有 MCP 顶层字段（`alertsRaised` / `alertsCleared` / `cyclesAdded` / `cyclesRemoved` 字符串别名、`activeProposalId`、`pushedTo` 以及 `context` / `delivery`）。`includeRaw:true` 返回的是**默认 summary + 上述 MCP 字段再追加完整 `evaluation`**（含 `virtualSnapshot` / `virtualProjection` / `overlay`，通常数百 KB），**不是回到旧 MCP 结构**，也不会丢掉摘要或 MCP 既有字段。HTTP `/api/proposals*` 仍原样返回完整 `evaluation`，不受本次 CLI/MCP 收口影响。

---

## 配置：`scada.yaml`（可选）

在目标仓库根目录放置 `scada.yaml` 即可启用自定义规则（可参考仓库内的 [scada.yaml](./scada.yaml) 与 [scada.example.yaml](./scada.example.yaml)）：

```yaml
layers:
  ui: ['src/ui/']
  session: ['src/session/']
  core: ['src/core/']
  state: ['src/state/']

rules:
  # 白名单：只有列出的跨层方向放行；同层依赖永远默认允许
  allowed:
    - { from: ui, to: [state, core] }
    - { from: session, to: [core, state] }
    - { from: core, to: [state] }

  # 显式禁区：优先级高于 allowed，把设计禁忌直接写进配置
  forbidden:
    - { from: ui, to: [session], reason: 'ui 不得直接依赖 session' }

  # 检查文件级运行时循环依赖（排除 type-only）与层间循环
  noCycles: true
  # 是否把 Python 函数/方法体内的延迟导入纳入环检测（默认 false）
  deferredCycles: false

  # 基于快照 topLevelDecls 检查文件职责，不重读源码
  # 注意：`const fn = () => {}` 按初始化表达式归为 function
  fileKinds:
    - { pattern: 'define_*.ts', allow: [const, function], forbid: [class] }
    - { pattern: 'type_*.ts', allow: [interface, type], forbid: [const, function, class] }

  # true 时才让纯 type-only 跨层导入也亮红灯；默认 false
  typeOnlyCrossLayer: false

  # 未命中任何层的内部文件处理策略：notice（琥珀提示）或 silent（静默）
  unlayered: notice

steadyState:
  enabled: true
  largeFileLoc: 400
  # largeFileLocByLayer: { ui: 600 }   # 可选：按层覆盖大文件行数阈值

sampling:
  includeTests: false     # 默认排除 *.test.* / *.spec.* / __tests__/ / *.min.js / *.bundle.js
  exclude: ['scripts']
  include: []             # 可选子树聚焦前缀（会与命令行 --scope 参数合并）
  languages: ['ts', 'python']  # 可选：ts | python；不写则按 --lang / 自动探测

python:
  sourceRoots: ['src', 'backend']  # 可选 Python 导入根（等价于 --python-path）
```

### 保守判定口径（宁漏勿误）

- 仅对解析确定性为 `confidence: "certain"` 的内部依赖判定跨层告警；解析不到的路径只画虚线、不亮红灯。
- `node_modules` / `node:*` / Python 标准库与第三方包等外部依赖不参与跨层判定。
- 纯类型引用（`import type { A }`、`import { type A }`、`export type { A } from`、Python `if TYPE_CHECKING:`）默认不触发跨层红灯与循环依赖告警。
- Python 函数/方法体内的导入为 `deferred: true`：**会**触发跨层红灯，但默认不参与环检测；仅当 `rules.deferredCycles: true` 时纳入。
- 哨兵层 `_unlayered` 与 `_root` 永不参与 `layerCycle` 层间环判定，确保大型混仓在只配置部分业务层时不因出圈依赖产生假红灯。

### 多 Worktree 一劳永逸配置建议

- 推荐在各 Worktree 根放独立 `scada.yaml`：层规则随该分支走，`Worktrees ▾` 会自动把仓内配置路径重基到目标 Worktree。
- 不想提交这份本地配置时，把它写入 `.git/info/exclude` 即可——本地生效、不改 `.gitignore`、零提交污染。也可以把共享配置放在仓库外：v0.10 会监视该显式 `--config` 文件（目录监听兼容原子重命名保存），改完自动热重载告警与层投影。

---

## Agent 与 MCP 上报接口

三种调用方式底层共用同一套会话与异变绑定逻辑，不绑定任何特定 Agent 框架：

### 1. CLI

```bash
node packages/cli/dist/bin.js report \
  --root /path/to/repo \
  --feature "加入会话恢复" \
  --measures "在 session/ 新增 2 个恢复函数并接入 UI" \
  --actor "coding-agent"
```

### 2. HTTP (`POST /api/journal`)

```bash
curl -X POST http://127.0.0.1:6205/api/journal \
  -H "content-type: application/json" \
  -d '{"feature":"加入会话恢复","measures":"改动 session/ 下 3 个文件","actor":"coding-agent"}'
```

返回 `201`，响应体中的 `delta` 即为服务端同一刻捕获的客观 `StructuralDelta`。

### 3. MCP (`stdio`)

在支持 MCP 的客户端配置中加入：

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

> **一个实例，多个项目——且零桌面抢占**：省略 `--root` 时 MCP 以**零扫描空态**启动，因此一个长驻进程可以同时服务多个项目、以及同一个仓库的多个 git worktree。Agent 通过 `open_workspace` 切仓；在切仓之前，其余工具都会返回清晰的 `isError` 明确提示这一点。默认 `open_workspace` 只作用于本地会话：**不写**共享 `recent-workspaces.json`（`recordRecent` 默认 `false`），也**不移动**桌面焦点；响应包含 `sessionId`、`workspaceId`、`attachedTo`、`desktopActiveUnchanged` 与 `delivery`。若希望启动即打开某个目录，传 `--root <dir>`（或使用 `dev --mcp`），之后仍可随时切换。

提供七个标准工具：

| 工具 | 作用 |
|---|---|
| `open_workspace` | 打开/切换工作区：`root`（必填）、`projectType?`、`scope?`、`configPath?`、`tsconfigPath?`、`pythonPaths?`、`includeTests?`、`recordRecent?`（默认 `false`）、`actor?`、`display?: none\|new_tab\|new_window`（默认 `none`）。默认会话隔离；返回 `sessionId`、`workspaceId`、`attachedTo`、`desktopActiveUnchanged` 与 `delivery`。路径或配置非法时返回 `isError`，且**不破坏先前已打开的仓库**。 |
| `get_architecture_state` | 先与磁盘刷新，再返回精简层态势、**全部存量告警及按规则分项计数（`counts.alertsByRule`）**、解析**诊断 `diagnostics`**（别名未加载 / Python 源码根失配）、当前 `StructuralDelta` 与方案摘要。 |
| `report_change` | 将 `{ feature, measures, notes?, actor? }` 与当刻 `StructuralDelta` 绑定，追加进**用户级状态目录**的 `journal.jsonl`（对目标仓库零写入）。 |
| `report_activity` | 上报当前 MCP 会话的工作状态：编辑租约 `{ file, phase?, actor?, ttlMs?, tool? }`；长耗时阶段 `{ stage, summary?, targets?, test?, proposalId?, ttlMs? }`，`file` 仅绑定文件/测试文件，`stage` 可无 `file`（`thinking` / `planning` / `reading` / `coding` / `running` / `writing-test` / `running-test` / `verifying` / `blocked` / `done`；工作状态默认 TTL 300000ms、上限 600000ms，`done` 清除）。可选 `action:{ id?, tool?, status:'running'\|'ok'\|'error'\|'unknown', target?, commandSummary?, durationMs? }` 写入本次工作状态的动作轨迹（最近 20 条，按 id upsert；绝不填原始命令/输出/凭据）。短超时投送给同仓库可写 desktop/dev，返回 `{ ok: true, sessionId, matchedTabs, conflicts }`，服务未起时静默返回。 |
| `export_mermaid` | 返回确定性 `.mmd` 文本：`level`、`layer?`、`direction?`、`includeTypeOnly?`、`includeExternal?`、`includeHeader?`、`maxNodes?`、`proposal?`（`active` / `none` / 方案 id）。 |
| `propose_changes` | 保存方案并立刻预演（`id?`、`title`、`actor?`、`summary?`、`ops`、`mode?: replace\|merge`、`activate?`、`target?: session\|new_tab\|new_window\|standalone\|tab:<id>`，默认 `session` 即不抢占桌面；`includeRaw?: boolean` 默认 `false`）。**默认返回 summary-first 摘要**：`id/title/summary/proposal/ops/progress/warnings/virtualAlertsByRule/virtualAlertsTotal/delta/annotations/context/delivery`，并保留旧 MCP 顶层字段 `alertsRaised` / `alertsCleared` / `cyclesAdded` / `cyclesRemoved`、`activeProposalId` 与 `pushedTo`；不含 `virtualSnapshot` / `virtualProjection` / `overlay`。显式 `includeRaw:true` 时返回**该默认 summary + MCP 字段再追加完整 `evaluation`**（含 `virtualSnapshot` / `virtualProjection` / `overlay`，通常数百 KB），**不是旧 MCP 结构**且不替换摘要字段。显式指定 target 才投送。 |
| `clear_proposal` | 退出预演；带 `{ id, delete: true }` 时连同方案文件一起删除。`target?` 默认 `session`（只清理本会话）；显式 `target="tab:<id>"` 才同步清理指定桌面标签。 |

---

## 实时协作光标与 Hook 挂载

实时协作光标是纯内存叠加层（零磁盘写入），由两类信号驱动：

| 信号来源 | 行为语义 | 画面表现 |
|---|---|---|
| **主动上报（Hook / 原生插件 / MCP `report_activity` / CLI `activity`）** | 每个会话持唯一主光标租约；写前 `editing`（默认 TTL 25s）、写后 `saved`（默认 TTL 6s）、结束 `idle` 立即清空；显式 `ttlMs` 上限 60s。 | 彩色光标 + 会话 / Agent 名。多会话同时写同一文件自动变红并显示 `⚡ 冲突`，顶栏同步更新冲突计数。 |
| **Watcher 零配置补集归因** | 无需挂 Hook：当前打开标签的采样源码落盘瞬间显示 8 秒绿色 `本地/人工` 光标；3s 内已被 Agent / 人工认领或单批 >5 文件（写入风暴抑制）自动跳过。 | 无需任何宿主接入即可看到绿色 `本地/人工` 光标。 |

- **Agent 工作带**：画布左下角实时显示每个会话的公开工作阶段：`thinking`（思考中）/ `planning`（规划中）/ `reading`（读代码）/ `coding`（写实现）/ `running`（执行命令）/ `writing-test`（TEST·写测试）/ `running-test`（跑测试）/ `verifying`（验证中）/ `blocked`（阻塞），并显示 `actor`、`summary`、关联 `targets`/测试文件与可选 `proposalId`。**动作轨迹**：每次编辑/测试/读/搜/命令在对应工作状态内追加最近 20 条 action（`id/tool/status/target/commandSummary/durationMs/startedAtMs`）；工作带行内“最近 N 步”可展开逐条（…运行 / ✓成功 / ✖失败 / ?超时未知）、工具/目标/安全命令摘要/耗时。`writing-test`/`running-test` 的会话光标附加 `TEST` 徽标；`test:{status:"running|passed|failed",passed?,failed?,total?}` 显示测试进度/通过/失败。测试文件即使未被采样（`includeTests:false`）也能在工作带显示；工作状态只属 `activity` 内存通道，不改结构快照、告警或冲突口径。`summary` 应是 Agent 主动上报的一句话公开进度，SCADA 不读取私密思维链；`stage:"done"` 或 TTL 到期自动消失。**Windows Hook 开销实测**（Node v24.12.0，编译产物 `dist/entry/hook-emit.js`，无运行中服务快速 fail-open，默认 `writes`，25 次）：min 63ms / median 69.8ms / p95 84.1ms / max 91.6ms；高频读/搜/命令动作默认关闭，按需显式启用 `CODE_SCADA_HOOK_ACTIONS`，避免拖慢日常编辑 Hook。
- **画布行为**：L1 自动折叠贴到所属层块并显示 `actor · filename`；L2 / 全景精准贴到文件块。Agent 按 `sessionId` 稳定分配 6 色之一，人工 / 本地为绿色，同文件并发写为红色并带 `⚡ 冲突`。
- **顶栏开关**：`光标`（`ActivityToggle`）一键开关整个叠加层（关闭显示 `光标关`；活跃显示 `编辑中 N` / `编辑中 N · ⚡ 冲突 M`）。关闭或空闲时保持 **0 光标 DOM / 0 `pan/zoom/resize` 视口监听 / 0 rAF / 0 定时器**。
- **1 行实测命令**：先用 `pnpm desktop` 或 `code-scada dev` 打开目标仓库并确保 `code-scada-hook` 已在 PATH（见下文），再执行：

```bash
code-scada-hook --phase editing --file /path/to/your-repo/src/app.ts --session demo-1 --actor "Agent-A"
```

换 `--session demo-2 --actor "Agent-B"` 对同一文件再跑一次即可看到红色冲突徽标。

### 如何挂载到各类 Agent 宿主

通用前提：先执行 `pnpm --filter @code-scada/cli link --global` 一次，把 `code-scada` 与 `code-scada-hook` 注册进 PATH；或执行 `code-scada activity --print-hook --root /path/to/your-repo` 一键打印直连 `dist/entry/hook-emit.js` 的绝对路径命令（零外部依赖，绕过重 CLI）。Hook 支持 `--file`、`--phase editing|saved|idle`、`--session`、`--actor`、`--kind agent|human`、`--root`、`--tool`、`--ttl`、`--timeout`（默认 150ms 硬超时）；异常、非法输入或匹配不到服务时一律静默 `exit 0`。

#### ① Claude Code / 兼容 Claude Code Hook 协议宿主（`settings.json` / `hooks.json`）

加入 `PreToolUse` + `PostToolUse` 两条命令。`code-scada-hook` 从 stdin 读取通用 Hook JSON，按 `/(edit|write|patch|create|replace|str_replace|multiedit)/i` 自动过滤读工具，并把 `Pre*` 映射为 `editing`、`Post*` 映射为 `saved`。未全局 link CLI 时，把 `code-scada-hook` 换成 `node /path/to/Code_Scada/packages/cli/dist/entry/hook-emit.js`。

> **P1 动作轨迹开关**：默认 `CODE_SCADA_HOOK_ACTIONS=writes` 只走写文件 Hook（保持最低开销）。要看到读/搜/命令/测试执行，需把宿主 matcher 扩到这些工具并在服务环境显式设置 `CODE_SCADA_HOOK_ACTIONS=reads` / `commands` / `all`；Windows 每次 command Hook 约多一次 Node 进程启动（实测 63–92ms），高频读/搜建议保持关闭或改用 DSH 进程内插件。动作按宿主 `tool_use_id` 配对；无 id 时只在 post 记录完成事件，不伪造 running→ok 配对。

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

#### ② Gemini CLI（`~/.gemini/settings.json`）

用 `BeforeTool` / `AfterTool` 调用 `code-scada-hook`，`matcher` 按宿主中的写文件工具名调整（如 `write_file|replace|edit_file`）。Hook 会把 `Before*` 映射为 `editing`、`After*` 映射为 `saved`，并自动过滤读工具。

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

#### ③ DeepSeek Harness / DSH（推荐：原生零子进程 Cordis 插件）

DSH 原生支持在 profile 的 `cordis.patch.yml` 中用相对路径挂载极薄 `.mjs` 插件：`tools/pre-execute` 里同步返回 `next()`（0ms 阻塞）并以 fire-and-forget 上报 `editing`，`tools/result` 成功后上报 `saved`，`agent/turn-stopping` 自动上报 `idle` 清光标；插件在进程内懒加载 `emitActivityOnce`，不启动任何子进程。把 `code-scada-cursor.mjs` 放在 `cordis.patch.yml` 同目录，并把 `/path/to/Code_Scada` 换成源码仓绝对路径（若工具传入工作区相对路径，请把 `root` 调到已打开仓库根）：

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

若已安装 `@deepseek-ai/dsh-hooks-claude-code`，也可直接复用 ① 的 `hooks.json`。

> **P1 说明**：上面的 DSH 示例插件只上报写文件的光标/阶段；`emitActivityOnce` 已支持 `stage`、`summary`、`routeFile` 与 `action:{id,tool,status,target?,commandSummary?,durationMs?}`，需要读/搜/命令动作时在插件的 `tools/pre-execute` / `tools/result` 用 `WeakMap` 按 invocation 生成稳定 id 并传入这些字段，同时用 `CODE_SCADA_HOOK_ACTIONS`（默认 `writes`，可设 `reads`/`commands`/`all`）控制采集开关。当前仓库不单独分发 DSH 插件文件，示例即文档模板。

#### ④ 任意脚本 / MCP 客户端

- **显式 CLI 参数**：`code-scada-hook --phase editing|saved|idle --file <FILE> --session <ID> --actor <NAME> --root <DIR>`（另支持 `--kind agent|human`、`--tool <NAME>`、`--stage <阶段>`、`--summary <文本>`、`--ttl <MS>`、`--timeout <MS>`）。无文件工作阶段直接走 CLI：`code-scada activity --stage thinking --summary "确认颜色来源" --targets packages/web/src/graph/styles.ts --actor "Agent-A" --session demo-1 --root <DIR>`。
- **MCP 工具**：直接调用第 7 个工具 `report_activity`：编辑文件传 `{ file, phase?, actor?, ttlMs?, tool? }`；思考/测试阶段传 `{ stage:"thinking", summary:"确认颜色来源", targets:["..."], proposalId? }` 或 `{ stage:"writing-test", file:"src/a.test.ts", summary:"补测试", test:{status:"failed",passed:11,failed:2} }`，完成后传 `{ stage:"done" }`。已运行的旧 MCP 会话需重启一次以加载新 schema。

### 看不到光标时的 4 步排查清单

1. **目录与标签匹配**：Code SCADA 桌面端 / dev 必须已打开 Agent 正在修改的**同一个目录或 git worktree**；未打开的 worktree 会被安全静默忽略。
2. **`--scope` 边界**：若标签开了 `--scope`，只有 `scope` 内的文件节点才在画布中（Watcher 也会过滤 `scope` 外文件）。
3. **宿主 Hook / MCP 是否生效**：不挂 Hook 时只在文件真正落盘后闪现 8 秒绿色 `本地/人工` 光标（且单批 >5 文件会触发风暴抑制）；挂完 Hook 或升级 v0.9 后需重载 / 重启对应宿主或 MCP 进程。
4. **顶栏开关与只读模式**：确认顶栏 `光标` 按钮未关闭，且目标服务不是 `--readonly` 只读实例（只读实例 `POST /api/activity` 返回 `403`）。

---

## HTTP & WebSocket 接口

全部数据端点都接受 `?tab=<id>` 指定某个工作区标签；省略时解析当前焦点标签，未知标签 id 返回 `404`。当服务端本身为只读实例，或请求带 `?readonly=1` / `x-scada-readonly: 1` 时，所有非 `GET`/`HEAD` 请求一律返回 `403 { "error": "只读观察模式禁止修改操作" }`（服务端只读无法被查询串或请求头解除）。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/state` | 返回当前 `Snapshot`、层投影、告警、基线 `StructuralDelta`、`diagnostics`、`localRoot`、`editorScheme`，以及 `proposals` 摘要与 `activeProposal`（预演态 + 进度）；尚未选仓时返回 `{ "empty": true }` |
| `GET` | `/api/workspace` | 当前工作区规格 + 最近项目列表（每条自动附带实时 `branch` 字段：当前 Git 分支名或 `null`，纯 `node:fs` 解析、不落盘）+ `{ activeTabId, tabs, readonly }`（欢迎态 `active: null`） |
| `DELETE` | `/api/workspace/recent` | 移除最近项目（不删除本地文件）：`?root=<path>` 移除单条、`?all=1` 清空整个列表，返回 `{ recent }`（剩余条目仍带实时分支）；参数均缺失返回 `400`，只读模式返回 `403` |
| `POST` | `/api/workspace/open` | 打开/切换工作区：`{ root, projectType?, scope?, configPath?, tsconfigPath?, pythonPaths?, includeTests?, target?: current\|new_tab, activateTab?, recordRecent?, restoreLastProposal?, view?, proposal? }`，返回 `{ active, activeTabId, tab, tabs, recent, state }` |
| `GET` | `/api/tabs` | `{ activeTabId, tabs, readonly }`；每个标签摘要含 `tabId`、去歧义 `label`、`root`、`branch`、`configSource`、`activeProposalId`、`active`、`configPath`、`scope` 与持久化视图 `view` |
| `POST` | `/api/tabs` | 新建标签（同仓标签不复用、不淘汰；上限 8 个，第 9 个返回 400）：工作区 spec 字段 + `proposal?`、`view?`、`activateTab?`、`recordRecent?`、`restoreLastProposal?`、`openWindow?`；返回 `201 { tab, tabs, activeTabId, state, url, readonlyUrl, windowOpened }` |
| `DELETE` | `/api/tabs/:tabId` | 关闭标签 → `200 { closed, activeTabId, tabs }`（未知标签 `404`） |
| `POST` | `/api/tabs/:tabId/focus` | 聚焦标签 → `200 { activeTabId, tab, tabs }`（未知标签 `404`） |
| `POST` | `/api/tabs/:tabId/view` | 持久化标签视图：`{ view: "L1"\|"L2"\|"all", layer: string\|null }`（L2 必须带 layer）→ `200 { tab, tabs }`；非法 `400`、未知标签 `404`、只读 `403` |
| `GET` | `/api/inbox` | 全局 Proposal Inbox `{ items, workspaceCount }`，汇总 `workspace-meta` 与当前打开标签（含未进 `recent` 的 Agent worktree）；条目含工作区/spec 字段、`proposalId`、`title`、`actor`、`updatedAt`、ops `counts`、`status: active\|saved`、`openTabId` 与 runtime `progress`（未打开工作区为 `null`） |
| `GET` | `/api/git/refs` | 分支 / tag / 最近 30 条 commit / 解析后的 GitHub HTTPS 地址（非 GitHub 为 `null`） |
| `GET` | `/api/git/worktrees?tab=<id>` | 按需返回该标签的 Worktree 清单 `{ isRepository, currentWorktreeRoot, subpath, worktrees }`；条目含 `name`、`worktreeRoot`、`mappedRoot`、`exists`、`branch`、`isMain`、`isCurrent`、`openTabId`、`activeLeases`、`conflicts` 与完整 `inheritedSpec`。只读模式允许 |
| `GET` | `/api/diff?base=<ref>&head=<ref>&includeGraph=1` | 纯内存版本结构对比；`includeGraph=1` 附带 head 侧快照/投影/告警供画布渲染 |
| `GET` | `/api/journal` | 查询 `journal.jsonl` 中的历史意图与异变记录 |
| `POST` | `/api/journal` | 上报 `{ feature, measures, notes?, actor? }` 并自动绑定当刻 `StructuralDelta`（返回 `201`） |
| `GET` | `/api/activity?tab=<id>` | 标签的纯内存活动快照 `{ tabId, leases, conflicts, recent, work? }`；`work` 为 Agent 工作阶段数组（无工作状态时省略），每项可含 `actions`（最近 20 条动作轨迹）；只读模式允许 |
| `POST` | `/api/activity` | 上报编辑租约 `{ sessionId, actor, file, phase, kind?, tool?, root?, ttlMs? }` 或工作阶段 `{ sessionId, actor, stage, summary?, targets?, test?, proposalId?, action?, file?, root?, ttlMs? }`（可带 `?tab=<id>`）；`action={id?,tool?,status:'running'|'ok'|'error'|'unknown',target?,commandSummary?,durationMs?}` 追加/更新该会话动作轨迹（按 id upsert，最多 20 条）；解析目标标签并返回 `{ matchedTabs, conflicts }`；`phase: "idle"` 释放租约，`stage:"done"` 清除工作状态；只读模式返回 `403` |
| `GET` | `/api/export?format=md\|json&scope=journal\|current&base=<ref>` | 导出 Markdown 或 JSON 报告（带附件下载头） |
| `GET` | `/api/export?format=mmd&level=L1\|L2\|all\|impact&layer=<name>&proposal=active\|none\|<id>&meta=1` | 导出确定性 `.mmd`（`text/plain` + 附件头）；`meta=1` 返回 JSON 指标（`code`、节点/边/行数、`estimatedTokens`、`truncated`）供浮层实时预览 |
| `GET` | `/api/proposals` | `{ activeId, proposals }` — 方案摘要（计数 + 是否激活） |
| `POST` | `/api/proposals` | 创建/替换方案：`{ proposal, activate? }` → `201 { proposal, evaluation, progress, context }` |
| `PATCH` | `/api/proposals/:id` | 增量合并 `ops` 与/或更新 `title`/`summary` → `200 { proposal, evaluation, progress, context }` |
| `POST` | `/api/proposals/:id/activate` | 激活预演 → `200 { activeId, evaluation, progress }` |
| `POST` | `/api/proposals/deactivate` | 退出预演 → `200 { activeId: null }` |
| `DELETE` | `/api/proposals/:id` | 删除方案 → `200 { deleted, activeId }` |
| `GET` | `/api/proposals/:id/progress` | 落地对账进度（已落地 / 待落码 / 计划外） |
| `POST` | `/api/baseline/reset` | 将当前基线重置为此刻工作区快照 |
| `GET` | `/api/health` | 健康检查（`{ ok, readonly, tabCount }`） |
| `WS` | `/ws` 与 `/ws?tab=<id>` | 连接后先推 `tabs` 帧（`activeTabId`、`tabs`、`readonly`），再推查看标签的 `state` 或 `empty`，随后实时推送。省略 `tab` 的 `/ws` 跟随焦点标签；绑定标签的客户端只收到该标签的 `state`/`journal` 帧，`tabs` 帧广播全体；`activity` 帧（`{ type: "activity", tabId, leases, conflicts, recent }`）推送给绑定 / 关注焦点的连接，`empty` 帧清空活动。轻量 `activity-summary` 帧（`{ type: "activity-summary", tabs: { [tabId]: { leases, localLeases, crossWorktreeLeases, conflicts, localConflicts, crossWorktreeConflicts } } }`）向所有客户端广播各标签计数；任何标签持有租约时新连接会收到当前摘要，`empty` 帧同时清空摘要。绑定标签被关闭时服务端保持绑定、只继续推 `tabs`，由前端回退到 `activeTabId` |

---

## 仓库结构与自检

本项目在 `core` / `cli` / `web` 三个包内采用严格**四层单向架构**，加上极薄桌面端共 **14 个架构层**，并通过仓库根目录的 [scada.yaml](./scada.yaml) 自我看守：

```text
packages/
├── core/     # 纯函数 DSP 内核（零常驻 I/O、零 LLM、零退出码）
│   └── src/ { index.ts, model/, extract/, analyze/, delta/ }
├── cli/      # 本地运行时宿主（Watcher、HTTP/WS、纯内存 GitReader、Store、MCP）
│   └── src/ { bin.ts, index.ts, entry/, session/, drivers/, shared/ }
├── web/      # ISA-101 大屏（React + Cytoscape + ELK Worker，经 HostBridge 解耦）
│   └── src/ { main.tsx, index.ts, ui/, session/, graph/, drivers/ }
└── desktop/  # <200 行 Electron 薄壳（WorkspaceManager + 原生多窗口 + HostBridge）
    └── src/ { main.ts, preload.cjs, desktop-helpers.ts }
```

运行态产物默认存放在用户级缓存目录（Windows `%LOCALAPPDATA%/code-scada/<仓库名>-<hash>/`、macOS/Linux `~/.cache/code-scada/<仓库名>-<hash>/`，支持 `CODE_SCADA_STATE_DIR` 覆盖），**不在目标仓库生成 `.scada/`，无需改动 `.gitignore`**：
- `cache/<sha>.json` — 历史 commit 快照缓存（校验 `schemaVersion` 与采样口径指纹）。
- `journal.jsonl` — 追加式意图与异变记录。
- `<workspace-id>/workspace-meta.json` — 工作区元数据索引（`lastActiveProposalId`、`lastView`、配置/采样字段），供全局收件箱与重启恢复使用；只写入状态目录。
- `desktop-session.json` — 桌面端标签组快照（`activeIndex` 与各标签 spec / `activeProposalId` / `view`），仅桌面宿主写盘，退出清理绝不清空。
- `active-servers.json` — 运行中服务注册表（desktop / dev / standalone、readonly 标记与持有的标签），用于同仓发现与投送。
- 当前工作区快照**永远从磁盘实时重算**，绝不读缓存冒充当前状态。

---

## 路线图与边界

### 当前进展与规划
- **v0.10.1（当前）**：**最近项目分支徽标、可移除/清空与 Vitest 状态隔离** —— 最近项目实时附带 Git 分支（`branchOf`，纯 `node:fs`、不落盘）、逐行 `×` 移除与一键清空（`DELETE /api/workspace/recent`，只读本地/服务端双重守卫，tmp + rename 落盘），以及 Vitest `globalSetup` 将 `CODE_SCADA_STATE_DIR` 隔离到独立临时目录并在 `teardown` 清理。已通过 62 个测试文件 / 612 个用例及 0 红灯 / 0 琥珀架构自扫。
- **v0.10（已完成）**：**Git Worktree 原生协同与显式配置文件热重载** —— 纯 `node:fs` 兄弟 Worktree 发现（零 `git` 子进程，只读 Git 白名单未松动）、按需 `Worktrees ▾` 切换器（monorepo 子路径映射 + `scope/configPath/tsconfigPath/projectType/pythonPaths` 继承）、`gitCommonDir` 路由的 Hook/CLI/MCP 跨分支投影（虚线 `[branch]` 光标与 `⚡ 跨分支冲突` 预警）、仅在本地实干时点亮的 `TabBar` 呼吸点（独立摘要通道，0 `AppShell`/`Canvas` 重渲染），以及监听目录、兼容原子重命名保存的显式 `--config` 热重载。已通过 62 个测试文件 / 612 个用例及 0 红灯 / 0 琥珀架构自扫。
- **v0.9（已完成）**：**实时协作光标、写冲突检测与零依赖 Hook** —— 纯内存活动租约内核（`ActivityTracker` + `ActivityHub`）、三通道零侵入接入（`code-scada-hook` 直连 `dist/entry/hook-emit.js`、CLI `code-scada activity`、MCP `report_activity`）、Watcher 补集归因（3s 归属窗外归为 `本地/人工`，>5 文件风暴抑制）、GPU 合成叠加层（L1 层块折叠 / L2 文件块定位与红色 `⚡ 冲突` 徽标）、顶栏 `ActivityToggle`，以及严格 ISA-101 零噪音护栏（零磁盘写入、空闲 0 DOM / 监听 / rAF、100ms 尾沿合批、活动/pan/zoom 0 React 重渲染与 0 ELK 重排）。其活动租约内核与 Hook 仍是 v0.10 协同层的底座。
- **v0.8（已完成）**：**多工作区并行标签与原生多窗口** —— 单服务最多 8 个独立预演标签（`/api/tabs*`、全部端点 `?tab=`、`/ws?tab=` 按标签隔离），worktree/分支/配置去歧义标签名，`openWindow:true` 触发真正的第二个原生 `BrowserWindow`；MCP `open_workspace` 默认会话隔离（`recordRecent:false`）并返回 `sessionId / workspaceId / attachedTo / desktopActiveUnchanged / delivery`，`propose_changes` / `clear_proposal` 默认 `target="session"`，显式 `tab:<id>` / `new_tab` / `new_window` / `standalone` 才投送。**独立只读观察与 HTTP 深链** —— `code-scada open --independent [--port 0|<n>] [--readonly]`、`propose --deliver none|new-tab|new-window|independent[:port]`、`propose --json` 自包含 `context`、硬性只读 `403` 守卫，以及一键复制 `/?tab=...&readonly=1&view=...&layer=...&proposal=...`。**全局 Proposal Inbox 与重启恢复** —— `GET /api/inbox` 跨工作区/Agent worktree 汇总方案并标注 active/saved、openTabId 与 progress，支持一键新标签/新窗口并排审阅；桌面端持久化标签组并在重启后恢复各标签 `activeProposalId` 与 L1/L2/all 视图。
- **v0.7（已完成）**：**拟修改蓝图预演与落地对账** —— 六类声明式原子操作、纯内存虚拟快照 + 完整 `AlertEngine` 重跑（跨层违规 / 新环 / 被消除告警）、补丁幻觉自检、ISA-101 虚线 plan 叠加（红灯实线压过任何 plan 样式）、Plan vs. Reality 落地进度、JSON 粘贴导入，以及 CLI / HTTP / MCP 三通道（`propose`、`/api/proposals*`、`propose_changes` / `clear_proposal`）。**确定性 Mermaid 导出** —— 四档粒度（`impact` / `L1` / `L2` / `all`）、逐字节可复现、自动 ID 与转义标签、`%%` 架构与告警头、精确 `linkStyle`，以及顶栏 `MMD ▾` 实时预览 + Token 估算 + 一键复制带围栏文本。另加 **`code-scada state`**（一次性只读快照，含 `alertsByRule` + `diagnostics`）与 **MCP 动态切仓**（`open_workspace`、零扫描空态启动、`pythonPaths` 感知的重开）。
- **v0.6（已完成）**：TypeScript AST + Python 3.12 静态 AST（按需加载 Tree-sitter WASM）；`--lang` / `--python-path`；`pyproject.toml` / `pyrightconfig.json` / PEP 420 `src/` 源码根发现；`TYPE_CHECKING` 与延迟导入语义；Python 感知的 Git 历史对比与缓存指纹隔离；极薄 Electron 桌面端（欢迎选仓、最近项目、顶栏工作区热切换）。
- **M1（已完成）**：ISA-101 L1/L2/L3/全景界面、ELK 走线、子树 scope、tsconfig 重基/别名诊断、聚合边报告、按层大文件阈值、`fs.watch` + WebSocket 遥测、零工作区写入缓存、纯内存 Git 历史对比、HTTP/CLI/MCP 遥测与 MD/JSON 导出。
- **M2（规划中）**：按需挂载 `TypeChecker` 抽取函数/类级 `calls` / `inherits` / `implements`；`git cat-file --batch` 优化万级文件历史读取。

### 明确不做
- CI 阻断门禁或基于架构告警的非零退出码
- 审批签字与例外豁免流程
- LLM 猜测连线或生成式结论

---

## 本地开发

```bash
pnpm install
pnpm build       # 构建 core / web (Vite + 清理校验) / cli / desktop，并拷贝静态资源进 cli/dist/web
pnpm typecheck   # 对四个包及全部 *.test.ts / *.test.tsx 执行类型检查
pnpm test        # 运行 Vitest 全量单测（62 文件 / 612 用例通过；状态目录自动隔离到临时目录）
pnpm desktop     # 启动 Electron 桌面端
pnpm desktop:dev # 先构建全部包，再启动桌面端
```

---

## 开源协议

[MIT](./LICENSE) © 2026 chinee0
