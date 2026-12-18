import cytoscape from 'cytoscape';
import type { Core } from 'cytoscape';
import { describe, expect, it } from 'vitest';

import type { ApiAlert, ApiDelta, ApiDisplayTree, ApiState } from '../drivers/api-types';
import { buildAllFilesGraph } from './build-all';
import { buildLayerGraph } from './build-l1';
import type { GraphModel } from './model';
import { DIMENSIONS, applyEdgeRoute, buildElements, containerIds } from './elements';
import { computeElkLayout } from './elk-layout';
import type { EdgeRoute, LayoutRequest, Point } from './layout';
import { GRAPH_STYLES } from './styles';

/**
 * 真几何单测：**真 elkjs + 无头 Cytoscape**。
 *
 * 上一轮靠"读代码"判断坐标对错，结果两处都错了（L1 层节点被当容器、compound child 的
 * position 语义写反）。这里改成用真实布局引擎跑一遍，再用 Cytoscape 自己算的
 * `boundingBox()` 断言"互不重叠、子节点在父块内"——几何问题只能这样钉。
 */

const EMPTY_DELTA: ApiDelta = {
  base: { kind: 'workspace' },
  head: { kind: 'workspace' },
  summary: '无结构变化',
  files: { added: [], removed: [], changed: [], locSurges: [] },
  declsAdded: [],
  edgesAdded: [],
  alertsRaised: [],
};

interface FileSpec {
  readonly path: string;
  readonly layer: string;
}

function displayFor(
  paths: readonly string[],
  fileLayer: Readonly<Record<string, string>>,
): ApiDisplayTree {
  const dirOf = (file: string): string =>
    file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '';
  const parentOfDir = (dir: string): string | null => {
    if (dir === '') return null;
    const cut = dir.lastIndexOf('/');
    return cut === -1 ? '' : dir.slice(0, cut);
  };
  const dirs = paths.map(dirOf);
  const split = dirs.map((dir) => (dir === '' ? [] : dir.split('/')));
  const first = split[0] ?? [];
  let common = first.length;
  for (const segments of split) {
    let index = 0;
    while (index < common && index < segments.length && segments[index] === first[index]) index += 1;
    common = index;
  }
  const root = first.slice(0, common).join('/');
  const allDirs = new Set<string>();
  for (const dir of dirs) {
    let current: string | null = dir;
    while (current !== null) {
      allDirs.add(current);
      if (current === root) break;
      current = parentOfDir(current);
    }
  }
  const sorted = [...allDirs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const nodes = sorted.map((dir) => {
    const parentDir = dir === root ? null : parentOfDir(dir);
    return {
      id: `dir:${dir}`,
      label: dir === '' ? '（根目录）' : dir.slice(dir.lastIndexOf('/') + 1),
      path: dir,
      parent: parentDir === null ? null : `dir:${parentDir}`,
      children: sorted
        .filter((candidate) => candidate !== dir && parentOfDir(candidate) === dir)
        .map((candidate) => `dir:${candidate}`),
    };
  });
  const layerAnchor: Record<string, string> = {};
  for (const layer of [...new Set(Object.values(fileLayer))].sort()) {
    const members = paths.filter((path) => fileLayer[path] === layer).map(dirOf);
    if (members.length === 0) continue;
    let anchor = members[0] ?? '';
    for (const dir of members.slice(1)) {
      while (anchor !== '' && dir !== anchor && !dir.startsWith(`${anchor}/`)) {
        anchor = parentOfDir(anchor) ?? '';
      }
    }
    layerAnchor[layer] = `dir:${anchor}`;
  }
  return {
    root: `dir:${root}`,
    nodes,
    fileParent: Object.fromEntries(paths.map((path) => [path, `dir:${dirOf(path)}`])),
    layerAnchor,
  };
}

function makeState(alerts: readonly ApiAlert[] = []): ApiState {
  const specs: FileSpec[] = [
    { path: 'src/ui/panels/A.tsx', layer: 'ui' },
    { path: 'src/ui/panels/B.tsx', layer: 'ui' },
    { path: 'src/ui/forms/C.tsx', layer: 'ui' },
    { path: 'src/ui/root.ts', layer: 'ui' },
    { path: 'src/core/adapter/D.ts', layer: 'core' },
    { path: 'src/core/stream/E.ts', layer: 'core' },
    { path: 'src/core/root.ts', layer: 'core' },
  ];

  const fileLayer: Record<string, string> = {};
  const layerFiles = new Map<string, string[]>();
  for (const spec of specs) {
    fileLayer[spec.path] = spec.layer;
    const bucket = layerFiles.get(spec.layer);
    if (bucket === undefined) layerFiles.set(spec.layer, [spec.path]);
    else bucket.push(spec.path);
  }

  const layerNames = [...layerFiles.keys()].sort();

  return {
    localRoot: '/repo',
    editorScheme: 'vscode',
    observedAtMs: 0,
    git: { isRepository: true, head: 'a'.repeat(40), branch: 'main', remote: null, reason: null },
    configSource: null,
    sampling: { includeTests: false, exclude: [] },
    snapshot: {
      schemaVersion: 1,
      root: '',
      files: specs.map((spec) => ({
        path: spec.path,
        loc: 20,
        topLevelDecls: [{ kind: 'const', name: 'x', line: 1, exported: true }],
      })),
      edges: [
        {
          from: 'src/ui/panels/A.tsx',
          to: 'src/core/adapter/D.ts',
          type: 'imports',
          typeOnly: false,
          line: 1,
          targetKind: 'internal',
          confidence: 'certain',
        },
        {
          from: 'src/ui/forms/C.tsx',
          to: 'src/ui/panels/A.tsx',
          type: 'imports',
          typeOnly: false,
          line: 1,
          targetKind: 'internal',
          confidence: 'certain',
        },
        {
          from: 'src/core/adapter/D.ts',
          to: 'src/core/stream/E.ts',
          type: 'imports',
          typeOnly: false,
          line: 1,
          targetKind: 'internal',
          confidence: 'certain',
        },
      ],
    },
    projection: {
      display: displayFor(specs.map((spec) => spec.path), fileLayer),
      names: layerNames,
      fileLayer,
      layers: layerNames.map((name) => ({
        name,
        files: layerFiles.get(name) ?? [],
        loc: 20,
        declCount: 1,
        edgeOut: 1,
        edgeIn: 1,
      })),
      layerEdges: [
        { from: 'ui', to: 'core', total: 1, runtime: 1, typeOnly: 0 },
        { from: 'ui', to: 'ui', total: 1, runtime: 1, typeOnly: 0 },
        { from: 'core', to: 'core', total: 1, runtime: 1, typeOnly: 0 },
      ],
    },
    alerts,
    delta: EMPTY_DELTA,
    baseline: { label: { kind: 'workspace' }, sha: null },
  };
}

function toRequest(graph: GraphModel): LayoutRequest {
  return {
    requestId: 1,
    direction: 'RIGHT',
    nodes: graph.nodes.map((node) => ({
      id: node.id,
      parent: node.parent,
      width: DIMENSIONS[node.kind].w,
      height: DIMENSIONS[node.kind].h,
    })),
    edges: graph.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target })),
  };
}

interface Box {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

function overlaps(a: Box, b: Box): boolean {
  return a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
}

/** 用真实 elk 布局，再把结果喂给无头 Cytoscape，返回可视模型。 */
async function renderHeadless(graph: GraphModel): Promise<Core> {
  const response = await computeElkLayout(toRequest(graph));
  const elements = buildElements(graph, response.positions, null);
  const cy = cytoscape({
    headless: true,
    styleEnabled: true,
    // 必须用**真样式**：容器的 padding / compound-sizing-wrt-labels 直接决定 boundingBox
    style: GRAPH_STYLES,
    // preset：不覆盖我们算好的绝对坐标（默认布局会把节点全塞到原点）
    layout: { name: 'preset' },
    elements: elements as never,
  });
  cy.layout({ name: 'preset' }).run();
  return cy;
}

function boxesOf(cy: Core, prefix: string): Array<{ id: string; box: Box }> {
  return cy
    .nodes()
    .filter((node) => node.id().startsWith(prefix))
    .map((node) => {
      const box = node.boundingBox({ includeLabels: false, includeOverlays: false });
      return { id: node.id(), box: { x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2 } };
    });
}

describe('几何 · L1 层间态势', () => {
  it('所有 layer 节点都有坐标且 boundingBox 互不重叠', async () => {
    const state = makeState();
    const graph = buildLayerGraph(state, { onlyChanged: false, includeTypeOnly: true });
    const cy = await renderHeadless(graph);

    const layers = boxesOf(cy, 'layer:');
    expect(layers.length).toBe(2);
    for (const layer of layers) {
      expect(layer.box.x2 - layer.box.x1).toBeGreaterThan(0);
      expect(layer.box.y2 - layer.box.y1).toBeGreaterThan(0);
    }

    // 关键断言 1：不能全叠在 (0,0)
    const distinct = new Set(layers.map((layer) => `${layer.box.x1},${layer.box.y1}`));
    expect(distinct.size).toBe(layers.length);

    // 关键断言 2：两两不重叠
    for (let i = 0; i < layers.length; i += 1) {
      for (let j = i + 1; j < layers.length; j += 1) {
        expect(overlaps(layers[i]!.box, layers[j]!.box)).toBe(false);
      }
    }
  });

  it('跨展示组 layerEdge（ui → core）经 INCLUDE_CHILDREN 布局后，路由仍贴住各自端口（container 偏移已加回）', async () => {
    const graph = buildLayerGraph(makeState(), { onlyChanged: false, includeTypeOnly: true });
    const request = toRequest(graph);
    const result = await computeElkLayout(request);
    const edge = graph.edges.find((item) => item.id === 'edge:ui->core');
    expect(edge).toBeDefined();
    const route = result.edgeRoutes['edge:ui->core'];
    expect(route).toBeDefined();
    const source = result.positions['layer:ui'];
    const target = result.positions['layer:core'];
    expect(source).toBeDefined();
    expect(target).toBeDefined();
    if (route === undefined || source === undefined || target === undefined) return;

    const half = (kind: keyof typeof DIMENSIONS): number => DIMENSIONS[kind].w / 2;
    // 源在自身右侧端口出、目标在自身左侧端口入：漏加或重复加 container 偏移都会让等式整体漂走。
    expect(Math.abs(route.start.x - (source.x + half('layer')))).toBeLessThanOrEqual(1);
    expect(Math.abs(route.start.y - source.y)).toBeLessThanOrEqual(DIMENSIONS.layer.h / 2);
    expect(Math.abs(route.end.x - (target.x - half('layer')))).toBeLessThanOrEqual(1);
    expect(Math.abs(route.end.y - target.y)).toBeLessThanOrEqual(DIMENSIONS.layer.h / 2);
  });
});

describe('几何 · 嵌套包裹块', () => {
  it('展示树目录容器按祖先链撑开：父块严格包住子块，同级容器互不重叠', async () => {
    const graph = buildAllFilesGraph(makeState(), { onlyChanged: false, includeTypeOnly: true });
    const cy = await renderHeadless(graph);

    const dirs = boxesOf(cy, 'dir:');
    expect(dirs.length).toBe(6);
    expect(dirs.some((item) => item.id === 'dir:src')).toBe(false);
    const parentById = new Map(graph.nodes.map((node) => [node.id, node.parent]));
    const byId = new Map(dirs.map((item) => [item.id, item]));
    for (const dir of dirs) {
      expect(dir.box.x2 - dir.box.x1).toBeGreaterThan(0);
      expect(dir.box.y2 - dir.box.y1).toBeGreaterThan(0);
      const parentId = parentById.get(dir.id) ?? null;
      if (parentId === null) continue;
      const parent = byId.get(parentId);
      expect(parent, `${dir.id} 的父容器必须存在`).toBeDefined();
      if (parent === undefined) continue;
      expect(dir.box.x1).toBeGreaterThanOrEqual(parent.box.x1 - 0.5);
      expect(dir.box.y1).toBeGreaterThanOrEqual(parent.box.y1 - 0.5);
      expect(dir.box.x2).toBeLessThanOrEqual(parent.box.x2 + 0.5);
      expect(dir.box.y2).toBeLessThanOrEqual(parent.box.y2 + 0.5);
    }
    const siblings = new Map<string, typeof dirs>();
    for (const dir of dirs) {
      const parentId = parentById.get(dir.id) ?? null;
      if (parentId === null) continue;
      const list = siblings.get(parentId);
      if (list === undefined) siblings.set(parentId, [dir]);
      else list.push(dir);
    }
    for (const bucket of siblings.values()) {
      for (let i = 0; i < bucket.length; i += 1) {
        for (let j = i + 1; j < bucket.length; j += 1) {
          expect(overlaps(bucket[i]!.box, bucket[j]!.box)).toBe(false);
        }
      }
    }
  });

  it('同一父目录下的子目录块互不重叠（任意嵌套深度）', async () => {
    const graph = buildAllFilesGraph(makeState(), { onlyChanged: false, includeTypeOnly: true });
    const cy = await renderHeadless(graph);

    // 夹具 7 个目录容器：src → ui/core → panels/forms、adapter/stream
    const dirs = boxesOf(cy, 'dir:');
    expect(dirs.length).toBe(6);
    expect(dirs.some((item) => item.id === 'dir:src')).toBe(false);
    const parentById = new Map(graph.nodes.map((node) => [node.id, node.parent]));
    const byParent = new Map<string | null, Array<{ id: string; box: Box }>>();
    for (const dir of dirs) {
      const parent = parentById.get(dir.id) ?? null;
      const bucket = byParent.get(parent);
      if (bucket === undefined) byParent.set(parent, [dir]);
      else bucket.push(dir);
    }

    for (const [, group] of byParent) {
      for (let i = 0; i < group.length; i += 1) {
        for (let j = i + 1; j < group.length; j += 1) {
          expect(overlaps(group[i]!.box, group[j]!.box)).toBe(false);
        }
      }
    }
  });

  it('每个文件节点中心严格落在其父包裹块内', async () => {
    const graph = buildAllFilesGraph(makeState(), { onlyChanged: false, includeTypeOnly: true });
    const cy = await renderHeadless(graph);

    const containers = containerIds(graph);
    const parentById = new Map(graph.nodes.map((node) => [node.id, node.parent]));

    let checked = 0;
    for (const node of cy.nodes()) {
      const id = node.id();
      if (containers.has(id)) continue;
      const parentId = parentById.get(id) ?? null;
      expect(parentId).not.toBeNull();

      const parent = cy.getElementById(parentId as string);
      const box = parent.boundingBox({ includeLabels: false, includeOverlays: false });
      const point = node.position();

      expect(point.x).toBeGreaterThan(box.x1);
      expect(point.x).toBeLessThan(box.x2);
      expect(point.y).toBeGreaterThan(box.y1);
      expect(point.y).toBeLessThan(box.y2);
      checked += 1;
    }
    expect(checked).toBe(7);
  });
});


/* ------------------------------------------------------------------ */
/* 走线：避障折点保真 + 零穿节点                                        */
/* ------------------------------------------------------------------ */

interface Rect {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

/** 节点包围盒（用请求里声明的宽高，与 Cytoscape 实际渲染尺寸一致）。 */
function nodeBox(centre: Point, width: number, height: number): Rect {
  return {
    x1: centre.x - width / 2,
    y1: centre.y - height / 2,
    x2: centre.x + width / 2,
    y2: centre.y + height / 2,
  };
}

/**
 * 复算 Cytoscape 的折点。
 *
 * 无头模式没有渲染器，`edge.segmentPoints()` 会抛 "getSegmentPoints is not a function"，
 * 所以这里按它**自己的源码**复算（bundled dist：`findSegmentsPoints` 与 `findMidptPtsEtc`）：
 *
 *   midpt  = S*(1-w) + T*w                  // edge-distances: 'node-position' → S/T 是节点中心
 *   normal = (-(T-S).y/|T-S|, (T-S).x/|T-S|) // 源码里的 vectorNormInverse = {-v.y, v.x}
 *   point  = midpt + normal * d
 *
 * 注意取的是 **Cytoscape 自己解析后的 pfValue**，不是我们写进去的原始数组——
 * 这样能同时验证"样式被接受"和"数值没被截断/镜像"。
 */
type StyleProbe = { pstyle: (name: string) => { pfValue?: number[]; strValue?: string } };

/** `pstyle` 存在于运行时元素上，但 @types/cytoscape 没给 Collection 暴露它，这里显式收窄。 */
const styleProbe = (element: unknown): StyleProbe => element as StyleProbe;

function computedSegmentPoints(
  element: unknown,
  source: Point,
  target: Point,
): Point[] {
  const probe = styleProbe(element);
  const weights = probe.pstyle('segment-weights').pfValue ?? [];
  const distances = probe.pstyle('segment-distances').pfValue ?? [];
  const dx = target.x - source.x;
  const dy = target.y - source.y;
  const length = Math.hypot(dx, dy) || 1;
  const nx = -dy / length;
  const ny = dx / length;

  const points: Point[] = [];
  for (let index = 0; index < Math.min(weights.length, distances.length); index += 1) {
    const w = weights[index]!;
    const d = distances[index]!;
    points.push({
      x: source.x * (1 - w) + target.x * w + nx * d,
      y: source.y * (1 - w) + target.y * w + ny * d,
    });
  }
  return points;
}

/** 线段与矩形是否相交（Liang–Barsky 裁剪）。 */
function segmentIntersectsRect(a: Point, b: Point, rect: Rect): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const clips: ReadonlyArray<readonly [number, number]> = [
    [-dx, a.x - rect.x1],
    [dx, rect.x2 - a.x],
    [-dy, a.y - rect.y1],
    [dy, rect.y2 - a.y],
  ];

  for (const [p, q] of clips) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
  }
  return true;
}

function polyline(route: EdgeRoute): Point[] {
  return [route.start, ...route.bends, route.end];
}

describe('几何 · 避障走线', () => {
  it('折点还原精度：Cytoscape 复算的 segmentPoints 与 elkjs bend 误差 < 1px', async () => {
    const request: LayoutRequest = {
      requestId: 1,
      direction: 'RIGHT',
      nodes: [
        { id: 'file:a', parent: null, width: 180, height: 44 },
        { id: 'file:b', parent: null, width: 180, height: 44 },
        { id: 'file:c', parent: null, width: 180, height: 44 },
        { id: 'file:d', parent: null, width: 180, height: 44 },
      ],
      edges: [
        { id: 'e1', source: 'file:a', target: 'file:b' },
        { id: 'e2', source: 'file:b', target: 'file:c' },
        { id: 'e3', source: 'file:a', target: 'file:c' },
        { id: 'e4', source: 'file:a', target: 'file:d' },
      ],
    };

    const result = await computeElkLayout(request);
    const graph: GraphModel = {
      level: 'ALL',
      title: 'route-fidelity',
      nodes: request.nodes.map((node) => ({
        id: node.id,
        label: node.id,
        kind: 'file' as const,
        signal: 'normal' as const,
        parent: null,
        meta: { red: 0, amber: 0, added: false, changed: false, entry: false },
      })),
      edges: request.edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        signal: 'normal' as const,
        label: '',
        total: 1,
        runtime: 1,
        typeOnly: 0,
      })),
    };

    const cy = cytoscape({
      headless: true,
      styleEnabled: true,
      style: GRAPH_STYLES,
      layout: { name: 'preset' },
      elements: buildElements(graph, result.positions, null, result.edgeRoutes) as never,
    });
    cy.layout({ name: 'preset' }).run();

    let checked = 0;
    for (const edge of request.edges) {
      const route = result.edgeRoutes[edge.id];
      expect(route).toBeDefined();
      if (route === undefined || route.bends.length === 0) continue;

      const element = cy.getElementById(edge.id);
      applyEdgeRoute(
        element,
        route,
        result.positions[edge.source]!,
        result.positions[edge.target]!,
      );

      // Cytoscape 真的接受了这套样式，而不是回退到别的曲线
      expect(styleProbe(element).pstyle('curve-style').strValue).toBe('round-segments');
      expect(styleProbe(element).pstyle('edge-distances').strValue).toBe('node-position');

      const points = computedSegmentPoints(
        element,
        result.positions[edge.source]!,
        result.positions[edge.target]!,
      );
      expect(points.length).toBe(route.bends.length);
      route.bends.forEach((bend, index) => {
        const point = points[index]!;
        const distance = Math.hypot(point.x - bend.x, point.y - bend.y);
        expect(distance).toBeLessThan(1);
      });
      checked += 1;
    }
    // 至少要对一条带折点的边做过逐点比对，否则这条测试是空转
    expect(checked).toBeGreaterThan(0);
  });

  it('零穿节点：跳列长边（port → model）不穿过中间节点（delta）', async () => {
    const request: LayoutRequest = {
      requestId: 2,
      direction: 'RIGHT',
      nodes: [
        { id: 'file:core-port', parent: null, width: 210, height: 46 },
        { id: 'file:core-delta', parent: null, width: 210, height: 46 },
        { id: 'file:core-model', parent: null, width: 210, height: 46 },
      ],
      edges: [
        { id: 'e1', source: 'file:core-port', target: 'file:core-delta' },
        { id: 'e2', source: 'file:core-delta', target: 'file:core-model' },
        // 跳列长边：正是浏览器里"横穿中间节点肚皮"的那一类
        { id: 'e3', source: 'file:core-port', target: 'file:core-model' },
      ],
    };

    const result = await computeElkLayout(request);
    const route = result.edgeRoutes['e3'];
    expect(route).toBeDefined();
    if (route === undefined) return;

    // 必须有折点：没有折点就意味着 elk 认为可以直连，那才会穿节点
    expect(route.bends.length).toBeGreaterThan(0);

    const middle = result.positions['file:core-delta']!;
    const box = nodeBox(middle, 210, 46);
    const points = polyline(route);
    for (let index = 0; index < points.length - 1; index += 1) {
      expect(segmentIntersectsRect(points[index]!, points[index + 1]!, box)).toBe(false);
    }

    // 中间节点确实夹在两端之间，否则这条断言就没意义
    const start = result.positions['file:core-port']!;
    const end = result.positions['file:core-model']!;
    expect(middle.x).toBeGreaterThan(Math.min(start.x, end.x));
    expect(middle.x).toBeLessThan(Math.max(start.x, end.x));
  });

  it('全图扫描：任何边的任何一段都不穿过非端点节点', async () => {
    const graph = buildAllFilesGraph(makeState(), { onlyChanged: false, includeTypeOnly: true });
    const request: LayoutRequest = {
      requestId: 3,
      direction: 'RIGHT',
      nodes: graph.nodes.map((node) => ({
        id: node.id,
        parent: node.parent,
        width: DIMENSIONS[node.kind].w,
        height: DIMENSIONS[node.kind].h,
      })),
      edges: graph.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target })),
    };

    const result = await computeElkLayout(request);
    const kindById = new Map(graph.nodes.map((node) => [node.id, node.kind]));
    const sizeOf = (id: string): { w: number; h: number } => {
      const dimensions = DIMENSIONS[kindById.get(id) ?? 'file'];
      return { w: dimensions.w, h: dimensions.h };
    };

    let crossings = 0;
    let segments = 0;
    for (const edge of graph.edges) {
      const route = result.edgeRoutes[edge.id];
      if (route === undefined) continue;
      const points = polyline(route);
      for (const node of graph.nodes) {
        if (node.id === edge.source || node.id === edge.target) continue;
        const centre = result.positions[node.id];
        if (centre === undefined) continue; // 容器没有坐标
        const size = sizeOf(node.id);
        const box = nodeBox(centre, size.w, size.h);
        for (let index = 0; index < points.length - 1; index += 1) {
          segments += 1;
          if (segmentIntersectsRect(points[index]!, points[index + 1]!, box)) crossings += 1;
        }
      }
    }

    // 打印实测值，别只给一个 0（0 也可能是"根本没检查"）
    expect(segments).toBeGreaterThan(0);
    expect(crossings).toBe(0);
  });
});
