/**
 * CLI 用法文本。
 *
 * 单独成文件的理由只有一个：`cli.ts` 要留在 400 行红线以内。用法文本是纯文案，
 * 留在解析器里会把"参数怎么解析"挤到看不见。
 */

import { CLI_VERSION } from '../shared/version.js';

export const USAGE = `Code SCADA ${CLI_VERSION} · 软件结构 DSP 监视台（零 LLM / 零门禁）

用量:
  code-scada dev     [--root <dir>] [--lang <auto|ts|python|ts,python>] [--python-path <dir>]... [--scope <dir>]... [--tsconfig <path>] [--port <n>] [--config <path>] [--include-tests] [--no-open] [--mcp]
  code-scada state   [--root <dir>] [--scope <dir>]... [--config <path>] [--tsconfig <path>] [--lang <auto|ts|python|ts,python>] [--python-path <dir>]... [--include-tests] [--json]
  code-scada diff    <base> [head] [--root <dir>] [--lang ...] [--python-path <dir>]... [--scope <dir>] [--tsconfig <path>] [--json] [--verbose] [--include-tests]
  code-scada report  --feature <s> --measures <s> [--notes <s>] [--actor <s>] [--url <url>] [--root <dir>] [--lang ...] [--python-path <dir>]...
  code-scada propose --file <path|-> [--root <dir>] [--url <url>] [--no-activate] [--json]
  code-scada export  [--format md|json|mmd] [--out <file>] [--current [--base <ref>]] [--verbose] [--root <dir>] [--lang ...] [--python-path <dir>]...
                     [--level L1|L2|all|impact] [--layer <name>] [--direction LR|TB] [--include-type-only] [--include-external] [--no-header] [--max-nodes <n>]
                     [--proposal active|none|<id>]
  code-scada mcp     [--root <dir>] [--scope <dir>]... [--config <path>] [--tsconfig <path>] [--lang ...] [--python-path <dir>]... [--include-tests]

说明:
  dev      监听工作区并起本地 HTTP/WS 服务；--mcp 时只跑 MCP(stdio)
  state    一次性只读扫描：打印全量层态势 / 存量告警（按规则分项）/ 解析诊断 / 异变摘要后立即退出
           不占端口、不挂 watch、不弹浏览器；--json 输出与 MCP get_architecture_state 同源
  diff     对比两个 Git ref（head 省略时与当前工作区）
  report   上报一条意图，服务端自动绑定当刻结构异变
  propose  保存一份拟修改方案并**事前预演**：打印拟增/改/删、预演新增红灯与新环、幻觉自检
           --file - 从 stdin 读 JSON；探测到同仓库 dev/Desktop 时热推大屏，否则本地落盘
  export   导出 Journal 存档（--current 导出当刻异变；--format mmd 导出 Mermaid 结构图）
           --proposal active 时导出拟修改的预演态，none 强制只导真实代码
  mcp      以 MCP stdio 服务运行（stdout 只输出 JSON-RPC 帧）
           省略 --root 时**空态启动**：不扫描 cwd，等你调用 open_workspace 传入项目目录；
           给了 --root 则启动即打开该目录，之后仍可用 open_workspace 切到其它项目 / git worktree

  大仓用法: --root 指向项目根（保住 tsconfig 的 paths），--scope 限定子树
            --tsconfig 显式指定配置；都不给时会从 --root 逐级向上查找最近的 tsconfig.json

退出码: 0 成功 / 2 用法错 / 1 内部故障。架构告警**永不**影响退出码。
`;
