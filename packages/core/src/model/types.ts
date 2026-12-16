/**
 * Code SCADA · 数据结构契约（v0.2）
 *
 * 本文件是 SPEC §3.1 的 TypeScript 落地。所有类型都是**纯数据**：
 * 只有可序列化字段，没有方法、没有时间戳、没有本机路径。
 *
 * 三条不可让步的约束（Step 1 验收会逐条实测）：
 * 1. `Snapshot` 不含 `generatedAt`、不含 `layer`；
 * 2. 所有路径是 POSIX `/` 相对路径（相对仓库根）；
 * 3. 数组顺序固定，序列化结果逐字节可复现。
 */

/** 快照 schema 版本。常量，不参与"代码是否变化"的判定。 */
export const SCHEMA_VERSION = 1;

/** 顶层声明种类。刻意不含 `enum` / `namespace`（SPEC 只定义这五种）。 */
export type DeclKind = 'const' | 'function' | 'class' | 'interface' | 'type';

/** M1 只有一种边。`calls` / `inherits` / `implements` 留给 M2 的 TypeChecker 扩展点。 */
export type EdgeType = 'imports';

/** 解析目标：命中本仓库文件集合为 internal，裸模块说明符为 external。 */
export type TargetKind = 'internal' | 'external';

/**
 * 边的可信度。
 * - `certain`：说明符被解析到确定目标（内部文件命中，或确定是外部裸模块）。
 * - `maybe`：相对/别名说明符没能解析到任何文件（文件缺失、或扩展名陌生）。
 *
 * `AlertEngine` **只认 `certain`**：宁可少报，不可错报。
 */
export type Confidence = 'certain' | 'maybe';

/** 一条顶层声明。`line` 为 1-based。 */
export interface TopLevelDecl {
  readonly kind: DeclKind;
  readonly name: string;
  readonly line: number;
  readonly exported: boolean;
}

/** 一个文件的结构事实。 */
export interface SnapshotFile {
  readonly path: string;
  readonly loc: number;
  readonly topLevelDecls: readonly TopLevelDecl[];
}

/** 一条文件级依赖事实。 */
export interface SnapshotEdge {
  readonly from: string;
  readonly to: string;
  readonly type: EdgeType;
  readonly typeOnly: boolean;
  readonly line: number;
  readonly targetKind: TargetKind;
  readonly confidence: Confidence;
  /** 仅 Python 函数/方法体内的延迟 import 为 true；省略表示常规模块顶层导入。 */
  readonly deferred?: boolean;
}

/**
 * 结构快照：某一次取样的全部静态事实。
 *
 * **没有** `generatedAt`：时间戳会让同代码两次取样产出不同字节，快照就不能当证据。
 * **没有** `layer`：层是"配置 + 目录"的函数，属运行期投影；写进快照等于改一次配置就污染全部历史。
 */
export interface Snapshot {
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly root: string;
  readonly files: readonly SnapshotFile[];
  readonly edges: readonly SnapshotEdge[];
}

/** 层间聚合边（给 ISA-101 L1 用）。 */
export interface LayerEdgeAggregate {
  readonly from: string;
  readonly to: string;
  readonly total: number;
  readonly runtime: number;
  readonly typeOnly: number;
}

/** 单个层的投影事实。 */
export interface ProjectedLayer {
  readonly name: string;
  /** 升序。 */
  readonly files: readonly string[];
  readonly loc: number;
  readonly declCount: number;
  readonly edgeOut: number;
  readonly edgeIn: number;
}

/** 运行期归层投影。**不是** Snapshot 的一部分。 */
export interface LayerProjection {
  /** 升序，含 `_root` / `_unlayered` 这类哨兵层。 */
  readonly names: readonly string[];
  readonly fileLayer: Readonly<Record<string, string>>;
  readonly layers: readonly ProjectedLayer[];
  readonly layerEdges: readonly LayerEdgeAggregate[];
}

/**
 * 告警规则标识。
 * 这些是**灯的开关**，不是错误码——没有任何一条会让进程失败（红线 2）。
 */
export type AlertRule =
  | 'crossLayerForbidden'
  | 'crossLayerNotAllowed'
  | 'unlayeredEdge'
  | 'fileCycle'
  | 'layerCycle'
  | 'fileKind'
  | 'largeFile';

export type AlertSeverity = 'red' | 'amber';

/**
 * 一条告警。
 *
 * `to` / `line` / `layer*` 可空：环告警没有单一目标行，大文件告警没有目标文件。
 * `members` 只在 `fileCycle` / `layerCycle` 上出现，承载环的全部成员（升序）。
 * `declKind` / `declName` 只在 `fileKind` 上出现，承载**稳定**的声明身份。
 *
 * 注意到 `line` 与 `message` 都不参与告警身份（见 `alertKey`）：行号会随
 * "顶部插一行注释"整体漂移，若进身份键，每次插入都会造出一批假的"告警消除 + 告警新增"。
 */
export interface Alert {
  readonly rule: AlertRule;
  readonly severity: AlertSeverity;
  readonly from: string;
  readonly to: string | null;
  readonly line: number | null;
  readonly layerFrom: string | null;
  readonly layerTo: string | null;
  readonly message: string;
  readonly members?: readonly string[];
  /** 仅 `largeFile`：文件行数。**不进 alertKey**，只用于排序与展示。 */
  readonly loc?: number;
  /** 仅 `fileKind`：违规声明的种类（稳定身份的一部分）。 */
  readonly declKind?: DeclKind;
  /** 仅 `fileKind`：违规声明的名字（稳定身份的一部分）。 */
  readonly declName?: string;
}

/** 快照来源标签。只描述"从哪来"，不存取值时间。 */
export type RefLabel =
  | { readonly kind: 'git'; readonly ref: string }
  | { readonly kind: 'workspace' }
  | { readonly kind: 'baseline'; readonly name: string };

/** 确定性结构事件。摘要模板的**唯一**变量来源。 */
export interface StructuralEvent {
  readonly code: string;
  readonly args: Readonly<Record<string, string | number | boolean>>;
}

/** 行数暴涨记录。 */
export interface LocSurge {
  readonly path: string;
  readonly from: number;
  readonly to: number;
  readonly delta: number;
}

/** 文件层面变化。 */
export interface FileChanges {
  /** 升序。 */
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
  readonly locSurges: readonly LocSurge[];
}

/** 一条声明级变化。 */
export interface DeclChange {
  readonly path: string;
  readonly kind: DeclKind;
  readonly name: string;
  /** 记为 null 表示"该侧没有这个声明"（删除时用）。 */
  readonly line: number | null;
}

/** 一条依赖级变化。 */
export interface EdgeChange {
  readonly from: string;
  readonly to: string;
  readonly typeOnly: boolean;
  /** 该侧的 `import` 行号；无则 null。 */
  readonly line: number | null;
  readonly fromLayer: string | null;
  readonly toLayer: string | null;
}

/** 一个环的增删。 */
export interface CycleChange {
  readonly scope: 'file' | 'layer';
  readonly members: readonly string[];
}

/**
 * 结构异变：两个快照之间的语义差异。
 *
 * 刻意**不**包含任何"因为所以"式的解释文本。`summary` 由 `events` 走固定模板渲染，
 * 模板里每个变量都必须在快照或事件里查得到（红线 1）。
 */
export interface StructuralDelta {
  readonly base: RefLabel;
  readonly head: RefLabel;
  readonly files: FileChanges;
  readonly declsAdded: readonly DeclChange[];
  readonly declsRemoved: readonly DeclChange[];
  readonly edgesAdded: readonly EdgeChange[];
  readonly edgesRemoved: readonly EdgeChange[];
  readonly alertsRaised: readonly Alert[];
  readonly alertsCleared: readonly Alert[];
  readonly cyclesAdded: readonly CycleChange[];
  readonly cyclesRemoved: readonly CycleChange[];
  readonly events: readonly StructuralEvent[];
  readonly summary: string;
}

/* ------------------------------------------------------------------ */
/* 配置                                                                */
/* ------------------------------------------------------------------ */

/** `scada.yaml` 的**已解析**形态。YAML 解析属 I/O 侧（cli），core 只吃这个对象。 */
export interface ScadaConfigInput {
  readonly layers?: Readonly<Record<string, readonly string[]>>;
  readonly rules?: {
    readonly allowed?: readonly { readonly from: string; readonly to: readonly string[] }[];
    readonly forbidden?: readonly {
      readonly from: string;
      readonly to: readonly string[];
      readonly reason?: string;
    }[];
    readonly noCycles?: boolean;
    readonly deferredCycles?: boolean;
    readonly fileKinds?: readonly {
      readonly pattern: string;
      readonly allow?: readonly DeclKind[];
      readonly forbid?: readonly DeclKind[];
    }[];
    readonly typeOnlyCrossLayer?: boolean;
    readonly unlayered?: 'silent' | 'notice';
  };
  readonly steadyState?: {
    readonly enabled?: boolean;
    readonly largeFileLoc?: number;
    /** 按层覆盖大文件阈值；键是层名，值是行数。未列出的层仍用 `largeFileLoc`。 */
    readonly largeFileLocByLayer?: Readonly<Record<string, number>>;
  };
}

/** 补全默认值后的配置。`null` 的 `layers` / `allowed` 表示"该维度未配置"。 */
export interface ResolvedConfig {
  readonly layers: Readonly<Record<string, readonly string[]>> | null;
  readonly allowed: readonly { readonly from: string; readonly to: readonly string[] }[] | null;
  readonly forbidden: readonly {
    readonly from: string;
    readonly to: readonly string[];
    readonly reason: string | null;
  }[];
  readonly noCycles: boolean;
  readonly deferredCycles: boolean;
  readonly fileKinds: readonly {
    readonly pattern: string;
    readonly allow: readonly DeclKind[] | null;
    readonly forbid: readonly DeclKind[];
  }[];
  readonly typeOnlyCrossLayer: boolean;
  readonly unlayered: 'silent' | 'notice';
  readonly steadyState: {
    readonly enabled: boolean;
    readonly largeFileLoc: number;
    readonly largeFileLocByLayer: Readonly<Record<string, number>>;
  };
}

/* ------------------------------------------------------------------ */
/* 适配器输入                                                          */
/* ------------------------------------------------------------------ */

/** 内存里的路径别名映射（从 `tsconfig.json` 解析而来，core 不读盘）。 */
export interface PathMapping {
  /** **相对 tsconfig 所在目录**的 baseUrl（该目录本身写作 `''`）。 */
  readonly baseUrl: string | null;
  readonly paths: Readonly<Record<string, readonly string[]>>;
  /**
   * 采样根相对 tsconfig 目录的路径（如 `src/features/sample`）。
   *
   * 只在使用 `--root <子目录>`、而 tsconfig 位于上层仓根时出现：
   * `paths` 展开出的目标以 tsconfig 目录为基准，需要先剥掉这段前缀才能落进采样根的坐标系。
   * 不以它开头的目标属于采样根之外的仓库文件——直接算外部，别误报 maybe。
   */
  readonly stripPrefix?: string;
}

/** Python 导入根解析参数（纯数据；core 不读盘）。 */
export interface PythonResolveOptions {
  /** 相对采样根的 Python 导入根前缀列表（如 `['src', '']`），按顺序探测。 */
  readonly sourceRoots: readonly string[];
  /** `--root` 位于大仓子目录时，相对外部导入根的前缀剥离（与 TS `stripPrefix` 对称）。 */
  readonly stripPrefix?: string;
}
