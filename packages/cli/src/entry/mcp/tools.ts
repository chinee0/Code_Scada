/**
 * MCP 工具清单（JSON Schema）单独成文件。
 *
 * 理由：五个工具的 schema 加起来 ~120 行，塞在 `handler.ts` 里会把"JSON-RPC 分发"
 * 这本该一眼读完的代码淹掉，也直接顶到 320 行红线。
 *
 * 取舍：`propose_changes.ops` 只给到"六个键、每个是对象/字符串数组"这一层，
 * 不再把六类操作的完整 schema 铺开——真正严格的校验在 core 的 `validateProposalInput`，
 * 它给的中文报错比 schema 精确得多（会指出 `ops.addFiles[2].path` 这种层级）。
 */

export const MCP_TOOLS = [
  {
    name: 'report_change',
    description:
      '上报一次改动意图（你打算/刚做了什么）。服务端会自动抓取当刻的结构异变并绑定成一条记录，写入**用户级状态目录**的 journal.jsonl（对目标仓库零写入）。若本机运行着同仓库的 Desktop/开发服务，会自动热推到大屏实时生效并返回 `pushedTo`（此时不再重复写本地 journal）。',
    inputSchema: {
      type: 'object',
      properties: {
        feature: { type: 'string', description: '这次改动的功能名（人话）' },
        measures: { type: 'string', description: '具体动了什么（文件/函数级别）' },
        notes: { type: 'string', description: '可选备注' },
        actor: { type: 'string', description: '可选署名（哪个 agent / 谁）' },
      },
      required: ['feature', 'measures'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_architecture_state',
    description:
      '取当前代码结构状态：层态势、**全量存量告警（按规则分项计数 alertsByRule）**、相对基线的结构异变、**解析诊断 diagnostics**（别名/Python 源码根失配时不会静默当作 0 违规）。返回紧凑 JSON。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'export_mermaid',
    description:
      '导出当前结构的 Mermaid .mmd 文本（确定性、可逐字节复现，适合粘给审阅 AI）。level 支持 L1 层间 / L2 单层 / all 全量 / impact 影响子图；level=L2 时需给 layer。proposal=active 时导出的是拟修改的**预演态**。',
    inputSchema: {
      type: 'object',
      properties: {
        level: { type: 'string', enum: ['L1', 'L2', 'all', 'impact'], description: '粒度，默认 L1' },
        layer: { type: 'string', description: 'level=L2 时必填的层名（如 core-delta）' },
        direction: { type: 'string', enum: ['LR', 'TB'], description: '布局方向，默认 LR' },
        includeTypeOnly: { type: 'boolean', description: '是否包含纯类型依赖边，默认 false' },
        includeExternal: { type: 'boolean', description: '是否包含外部模块节点，默认 false' },
        includeHeader: { type: 'boolean', description: '是否带顶部 %% 架构摘要与告警头，默认 true' },
        proposal: {
          type: 'string',
          description: 'active（默认，导出预演态）| none（只看真实代码）| 具体方案 id',
        },
        maxNodes: { type: 'number', description: '节点上限，默认 120' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'propose_changes',
    description:
      '保存一份拟修改方案并立刻预演（不改你的代码），**默认 summary-first**：只返回 id/title/proposal+ops、progress、warnings、delta（summary/alertsRaised/alertsCleared/cyclesAdded/cyclesRemoved）、virtualAlertsByRule、annotations.fileStatus 与 context，不包含 virtualSnapshot / virtualProjection / overlay 等原始大对象。需要完整旧结构时显式传 includeRaw:true（响应会携带完整 evaluation，通常数百 KB）。**默认 target="session" 只写本会话与落盘，不触碰桌面端**；显式传 target 才投送：new_tab（后台新标签，零抢占）/ new_window（新窗口）/ standalone（本进程独立只读观察端口）/ tab:<id>（指定桌面标签）。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '方案 id；缺省按标题派生稳定 id' },
        title: { type: 'string', description: '方案标题（人话）' },
        actor: { type: 'string', description: '可选署名' },
        summary: { type: 'string', description: '可选一句话说明' },
        mode: {
          type: 'string',
          enum: ['replace', 'merge'],
          description: '同 id 已存在时：replace 整份替换（默认），merge 增量合并 ops',
        },
        activate: { type: 'boolean', description: '是否立刻激活预览，默认 true' },
        includeRaw: {
          type: 'boolean',
          description:
            '显式 opt-in 完整原始预演：true 时返回 evaluation（含 virtualSnapshot / virtualProjection / overlay，通常数百 KB）；默认 false 只回紧凑摘要。',
        },
        target: {
          type: 'string',
          description: '投送目标："session"（默认，不抢占桌面）| "new_tab" | "new_window" | "standalone" | "tab:<id>"',
        },
        ops: {
          type: 'object',
          description:
            '六类原子操作：addFiles[{path,decls?,loc?,note?}] / removeFiles[string] / moveFiles[{from,to}] / modifyFiles[{path,addDecls?,removeDecls?,locDelta?}] / addEdges[{from,to,typeOnly?,deferred?,targetKind?}] / removeEdges[{from,to}]',
          properties: {
            addFiles: { type: 'array', items: { type: 'object' } },
            removeFiles: { type: 'array', items: { type: 'string' } },
            moveFiles: { type: 'array', items: { type: 'object' } },
            modifyFiles: { type: 'array', items: { type: 'object' } },
            addEdges: { type: 'array', items: { type: 'object' } },
            removeEdges: { type: 'array', items: { type: 'object' } },
          },
          additionalProperties: false,
        },
      },
      required: ['title', 'ops'],
      additionalProperties: false,
    },
  },
  {
    name: 'clear_proposal',
    description:
      '退出拟修改预览（不传 id 时）。给 id + delete=true 会连同方案文件一起删除；只给 id 则该方案处于激活态时退出预览。**默认 target="session" 只清理本会话**；显式传 target="tab:<id>" 才同步清理指定桌面标签。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '可选：方案 id' },
        delete: { type: 'boolean', description: '是否连同方案一起删除' },
        target: {
          type: 'string',
          description: '清理目标："session"（默认，仅本会话）| "tab:<id>"（同步清理指定桌面标签）',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'open_workspace',
    description:
      '打开/切换 MCP 的当前工作区（一个 MCP 实例可服务多个项目与 git worktree）。**默认只打开本地会话，不写共享 recent-workspaces.json，也不触碰桌面端**；display 显式指定才在桌面端后台新开标签（零抢占）。成功返回精简状态（含 diagnostics 与 alertsByRule、sessionId、workspaceId、attachedTo、delivery）。',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: '项目根目录（本地绝对路径）' },
        projectType: {
          type: 'string',
          enum: ['auto', 'ts', 'python', 'mixed'],
          description: '项目类型，默认 auto',
        },
        scope: { type: 'array', items: { type: 'string' }, description: '子树聚焦前缀（可多选）' },
        configPath: { type: ['string', 'null'], description: 'scada.yaml 路径；缺省读 <root>/scada.yaml' },
        tsconfigPath: { type: ['string', 'null'], description: '显式 tsconfig 路径' },
        pythonPaths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Python 导入根（相对 root），可多选',
        },
        includeTests: { type: ['boolean', 'null'], description: '是否采样测试文件' },
        recordRecent: {
          type: 'boolean',
          description: '是否写入共享 recent-workspaces.json，默认 false（会话隔离）',
        },
        actor: { type: 'string', description: '可选署名' },
        display: {
          type: 'string',
          enum: ['none', 'new_tab', 'new_window'],
          description: '是否额外投送到桌面端新标签/新窗口，默认 none（不抢占桌面）',
        },
      },
      required: ['root'],
      additionalProperties: false,
    },
  },
  {
    name: 'report_activity',
    description:
      '上报当前工作状态（纯内存 TTL、零落盘、零门禁）：编辑文件用 file+phase；思考/规划/写测试/跑测试等长耗时阶段用 stage+summary（可只带 targets，不必绑定文件），阶段切换时调用，超过 TTL 请刷新。自动署名为本 MCP 会话并短超时投送给同仓库运行中的可写桌面/dev 服务；服务未起也静默返回 ok:true。',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: '绑定文件路径（编辑中的文件或测试文件；相对当前工作区 root 或绝对路径）' },
        phase: { type: 'string', enum: ['editing', 'saved', 'idle'], description: '编辑租约阶段（配合 file），默认 editing' },
        stage: {
          type: 'string',
          enum: ['thinking', 'planning', 'reading', 'coding', 'running', 'writing-test', 'running-test', 'verifying', 'blocked', 'done'],
          description: '工作阶段；thinking/planning 等可无 file。done 清除本会话工作状态',
        },
        summary: { type: 'string', description: '给大屏展示的一句话公开进度（不填私密思维链），最长 160 字' },
        targets: { type: 'array', items: { type: 'string' }, description: '关联文件/目录（相对 root，最多 8 个）' },
        test: {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['running', 'passed', 'failed'] },
            passed: { type: 'number' },
            failed: { type: 'number' },
            total: { type: 'number' },
          },
          required: ['status'],
          additionalProperties: false,
          description: '测试进度/结果（可随 writing-test / running-test 上报）',
        },
        proposalId: { type: 'string', description: '可选关联的方案 id' },
        action: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            tool: { type: 'string' },
            status: { type: 'string', enum: ['running', 'ok', 'error', 'unknown'] },
            target: { type: 'string' },
            commandSummary: { type: 'string' },
            durationMs: { type: 'number' },
          },
          required: ['status'],
          additionalProperties: false,
          description: '可选执行动作事件（安全摘要，勿填完整命令/输出/凭据）',
        },
        actor: { type: 'string', description: '可选署名，缺省为本 MCP 会话 id' },
        ttlMs: { type: 'number', description: '有效时长（ms）：编辑租约上限 60000，工作阶段默认 300000 上限 600000' },
        tool: { type: 'string', description: '可选工具名' },
      },
      required: [],
      additionalProperties: false,
    },
  },
] as const;

export const TOOL_NAMES: ReadonlySet<string> = new Set(MCP_TOOLS.map((tool) => tool.name));
