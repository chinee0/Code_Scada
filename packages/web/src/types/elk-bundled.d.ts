/**
 * `elkjs/lib/elk.bundled.js` 是同步版（不自己再 spawn 一个 Worker）。
 *
 * 我们本来就已经跑在 Web Worker 里，再套一层嵌套 Worker 既多余又容易在
 * 某些浏览器/打包器组合下失败。用 bundled 版 = 我们自己的 worker 是唯一的线程边界。
 *
 * 这里只声明我们真正用到的形状；边路由点（`sections`）是避障走线的来源，
 * 少声明它就会在类型层面"看不见折点"，最后只能退回盲目走线。
 */
declare module 'elkjs/lib/elk.bundled.js' {
  export interface ElkPoint {
    x: number;
    y: number;
  }

  export interface ElkEdgeSection {
    id: string;
    startPoint: ElkPoint;
    endPoint: ElkPoint;
    bendPoints?: ElkPoint[];
  }

  export interface ElkExtendedEdge {
    id: string;
    sources: string[];
    targets: string[];
    /** 该边所属的容器 id；`root` 表示整图坐标系。嵌套图的边坐标相对它。 */
    container?: string;
    sections?: ElkEdgeSection[];
  }

  export interface ElkNode {
    id: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    children?: ElkNode[];
    edges?: ElkExtendedEdge[];
  }

  export interface ElkGraph {
    id: string;
    layoutOptions?: Record<string, string>;
    children?: ElkNode[];
    edges?: ElkExtendedEdge[];
  }

  export default class ELK {
    constructor(options?: Record<string, unknown>);
    layout(graph: ElkGraph): Promise<ElkGraph>;
  }
}
