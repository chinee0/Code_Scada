/**
 * Cytoscape 画布。
 *
 * 三个结构决策：
 * 1. **包裹块**用 compound node：目录/层是父节点，文件挂 `parent`，位置与尺寸由 Cytoscape 撑开；
 * 2. **布局**由 Worker 里的 elkjs 层级布局算好，画布只按 `preset` 摆放（确定性）；
 * 3. **边**用 `taxi` 正交折线，横向布局时走 rightward，纵向时走 downward——斜线是"看不清"的元凶。
 *
 * 两个必须分开的副作用：
 * - **布局**只依赖 `graph` 与方向：点选/聚焦绝不能让图重排，否则用户调好的视角会被 `fit()` 弹回去；
 * - **高亮**只依赖 `selectedId` 与焦点：只切 class，不碰布局与视口。
 */

import cytoscape from 'cytoscape';
import type { Core } from 'cytoscape';
import { useCallback, useEffect, useRef } from 'react';

import type { GraphModel } from '../graph/model';
import type { ActivityStore } from '../session/activity-store';
import {
  captureViewportAnchor,
  patchGraphElements,
  preserveViewportAnchor,
  replaceGraphElements,
} from '../graph/canvas-sync';
import { DIMENSIONS } from '../graph/elements';
import { MAX_ZOOM, MIN_ZOOM, attachViewportControls, zoomAroundCenter } from './viewport';
import { GRAPH_STYLES } from '../graph/styles';
import { createLayoutWorker, fallbackLayout } from '../graph/layout';
import type { EdgeRoute, LayoutDirection, LayoutRequest, LayoutResponse, Point } from '../graph/layout';
import { CanvasViewportState, viewContextKey } from '../graph/viewport-policy';
import { AgentWorkRail } from './AgentWorkRail';
import { CursorOverlay } from './CursorOverlay';

interface CanvasProps {
  readonly graph: GraphModel;
  readonly viewKey: string;
  readonly selectedId: string | null;
  readonly direction: LayoutDirection;
  readonly onSelectNode: (id: string) => void;
  readonly onBackground: () => void;
  readonly activityStore: ActivityStore;
  readonly showCursors: boolean;
  readonly showCrossWorktree?: boolean;
}


/**
 * 点击某个节点后保持明亮的集合。
 *
 * 容器要特殊处理：点一个包裹块时，块内**所有文件**都该保持明亮——
 * 否则用户点"ui 层"只会看到一个空框，块里的文件全被淡掉了。
 */
function focusSetFor(cy: Core, id: string): Set<string> {
  const keep = new Set<string>([id]);
  const node = cy.getElementById(id);
  if (node.length === 0) return keep;

  const members: Array<{ id: () => string; ancestors: () => { forEach: (fn: (ele: { id: () => string }) => void) => void } }> = [];
  node.forEach((element) => {
    members.push(element);
  });
  if (node.isParent()) {
    node.descendants().forEach((descendant) => {
      members.push(descendant);
    });
  }

  for (const member of members) {
    keep.add(member.id());
    member.ancestors().forEach((ancestor) => {
      keep.add(ancestor.id());
    });
  }
  // 直接邻居（上/下游）连同它们的祖先一起保留，才能看出"这条线连到哪"。
  for (const member of members) {
    cy.getElementById(member.id())
      .neighborhood('node')
      .forEach((neighbor) => {
        keep.add(neighbor.id());
        neighbor.ancestors().forEach((ancestor) => {
          keep.add(ancestor.id());
        });
      });
  }
  return keep;
}

function applyFocus(cy: Core, id: string | null): void {
  if (id === null) {
    cy.elements().removeClass('dimmed focused');
    return;
  }
  const keep = focusSetFor(cy, id);
  cy.elements().forEach((element) => {
    const elementId = element.id();
    let visible: boolean;
    if (keep.has(elementId)) {
      visible = true;
    } else if (element.isEdge()) {
      // 边只有在两端都还亮着时才保留，否则会横穿一堆淡出节点，很脏。
      const endpoints = element.connectedNodes();
      visible =
        endpoints.length >= 2 &&
        keep.has(String(endpoints[0]?.id())) &&
        keep.has(String(endpoints[1]?.id()));
    } else {
      visible = false;
    }
    element.toggleClass('dimmed', !visible);
    element.toggleClass('focused', elementId === id);
  });
}

export function Canvas({ graph, viewKey, selectedId, direction, onSelectNode, onBackground, activityStore, showCursors, showCrossWorktree = true }: CanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cyRef = useRef<Core | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const requestSeq = useRef(0);
  const focusedRef = useRef<string | null>(null);
  const lastOperatedLeafRef = useRef<string | null>(null);
  const selectedRef = useRef<string | null>(selectedId);
  selectedRef.current = selectedId;
  const viewportStateRef = useRef(new CanvasViewportState());
  const lastGraphRef = useRef<GraphModel | null>(null);
  const lastRoutesRef = useRef<Readonly<Record<string, EdgeRoute>>>({});

  const handlers = useRef({ onSelectNode, onBackground });
  handlers.current = { onSelectNode, onBackground };
  const layoutSyncRef = useRef<Set<() => void>>(new Set());
  const registerLayoutSync = useCallback((fn: () => void): (() => void) => {
    layoutSyncRef.current.add(fn);
    return () => { layoutSyncRef.current.delete(fn); };
  }, []);
  const viewportSyncRef = useRef<Set<() => void>>(new Set());
  const viewportAttachedRef = useRef(false);
  const dispatchViewport = useCallback((): void => {
    for (const sync of viewportSyncRef.current) sync();
  }, []);
  const syncViewportAttachment = useCallback((): void => {
    const cy = cyRef.current;
    if (cy === null) return;
    const attached = viewportAttachedRef.current;
    if (viewportSyncRef.current.size > 0 && !attached) {
      cy.on('pan zoom resize', dispatchViewport);
      viewportAttachedRef.current = true;
    } else if (viewportSyncRef.current.size === 0 && attached) {
      cy.off('pan zoom resize', dispatchViewport);
      viewportAttachedRef.current = false;
    }
  }, [dispatchViewport]);
  const registerViewportSync = useCallback((fn: () => void): (() => void) => {
    viewportSyncRef.current.add(fn);
    syncViewportAttachment();
    return () => {
      viewportSyncRef.current.delete(fn);
      syncViewportAttachment();
    };
  }, [syncViewportAttachment]);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return undefined;

    const cy = cytoscape({
      container,
      elements: [],
      style: GRAPH_STYLES,
      layout: { name: 'preset' },
      // 滚轮交给 viewport.ts 接管（Cytoscape 的 wheelSensitivity 归一化后再乘系数，
      // 一格只缩 0.4%，还会打 warn）。这里关掉它自带的缩放监听，避免双重处理。
      userZoomingEnabled: false,
      // 锁定 ELK 算好的坐标：左键按在节点/包裹块上拖动时不该把图元拖偏，
      // 否则会把 round-segments 正交走线拉断、和避障折点对不上。
      autoungrabify: true,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      boxSelectionEnabled: false,
    });

    // 原生滚轮缩放 + 中键平移。清理必须早于 cy.destroy()。
    const detachViewport = attachViewportControls(container, cy);

    cy.on('tap', 'node', (event) => {
      const id = String(event.target.id());
      // 容器被点到也算"聚焦它这一块"，不是错误操作。
      focusedRef.current = id;
      lastOperatedLeafRef.current = event.target.isParent() ? null : id;
      applyFocus(cy, id);
      handlers.current.onSelectNode(id);
    });
    cy.on('tap', (event) => {
      if (event.target !== cy) return;
      // 点空白只取消焦点，**不**把用户踢回 L1（返回 L1 只走面包屑 / 顶栏）。
      focusedRef.current = null;
      applyFocus(cy, null);
      handlers.current.onBackground();
    });

    cyRef.current = cy;
    syncViewportAttachment();
    return () => {
      detachViewport();
      if (viewportAttachedRef.current) {
        cy.off('pan zoom resize', dispatchViewport);
        viewportAttachedRef.current = false;
      }
      cy.destroy();
      cyRef.current = null;
    };
  }, [dispatchViewport, syncViewportAttachment]);

  // 同视图同拓扑只 patch；拓扑变化才重排，叶子锚点保视口；空图不消耗首屏 fit。
  useEffect(() => {
    const cy = cyRef.current;
    if (cy === null) return undefined;
    const plan = viewportStateRef.current.begin(graph, viewContextKey(viewKey, direction));
    if (plan.mode === 'patch') {
      patchGraphElements(cy, graph, selectedRef.current, lastRoutesRef.current);
      lastGraphRef.current = graph;
      return undefined;
    }
    if (plan.mode === 'empty') {
      requestSeq.current += 1;
      cy.elements().remove();
      focusedRef.current = null;
      lastGraphRef.current = graph;
      lastRoutesRef.current = {};
      return undefined;
    }
    const anchor = plan.contextChanged
      ? null
      : captureViewportAnchor(cy, lastGraphRef.current ?? graph, graph, [
          selectedRef.current,
          lastOperatedLeafRef.current,
        ]);
    requestSeq.current += 1;
    const request: LayoutRequest = {
      requestId: requestSeq.current,
      direction,
      // 注意：这里**不再传 isContainer**。谁有子节点由 parent 引用关系推导，
      // 从协议层消除"L1 的层节点被误当容器"这类错。
      nodes: graph.nodes.map((node) => ({
        id: node.id,
        parent: node.parent,
        width: DIMENSIONS[node.kind].w,
        height: DIMENSIONS[node.kind].h,
      })),
      edges: graph.edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
      })),
    };

    const apply = (
      positions: Readonly<Record<string, Point>>,
      routes: Readonly<Record<string, EdgeRoute>> = {},
    ): void => {
      focusedRef.current = null;
      replaceGraphElements({ cy, graph, positions, routes, selectedId: selectedRef.current, direction });
      if (viewportStateRef.current.pendingInitialFit || anchor === null) cy.fit(undefined, 56);
      else preserveViewportAnchor(cy, anchor);
      viewportStateRef.current.commit(plan.signature, graph.nodes.length);
      lastGraphRef.current = graph;
      lastRoutesRef.current = routes;
      for (const sync of layoutSyncRef.current) sync();
    };

    const worker = workerRef.current ?? (workerRef.current = createLayoutWorker());
    if (worker === null) {
      apply(fallbackLayout(request).positions, {});
      return undefined;
    }

    const onMessage = (event: MessageEvent<LayoutResponse>): void => {
      const response = event.data;
      if (response.requestId !== request.requestId) return;
      // 布局失败（elk 报错）时退化为网格，宁可丑也不能空。
      const usable = Object.keys(response.positions).length > 0;
      const positions = usable ? response.positions : fallbackLayout(request).positions;
      // 布局失败时没有路由点，边会退回 taxi 正交走线。
      apply(positions, usable ? response.edgeRoutes : {});
    };

    // Worker 起不来 / 脚本 404 / 语法错误：必须立刻退回网格，
    // 否则画布会永久空白，而用户只会看到"这工具没反应"。
    const onError = (event: Event | MessageEvent): void => {
      console.error('[canvas] 布局 Worker 失败，退回网格布局', event);
      apply(fallbackLayout(request).positions, {});
      worker.terminate();
      workerRef.current = null;
    };

    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.addEventListener('messageerror', onError);
    worker.postMessage(request);

    return () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      worker.removeEventListener('messageerror', onError);
    };
  }, [graph, viewKey, direction]);

  // 高亮：只依赖 selectedId，不碰布局与视口。
  useEffect(() => {
    const cy = cyRef.current;
    if (cy === null) return;
    cy.nodes().forEach((node) => {
      node.toggleClass('selected', node.id() === selectedId);
    });
  }, [selectedId]);

  // 卸载时真正释放 Worker 线程。
  useEffect(
    () => () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    },
    [],
  );

  return (
    <>
      <div className="canvas" ref={containerRef} />
      {/* 必须与 .canvas 同级：Cytoscape 会清空并接管 containerRef 内部。 */}
      <div className="zoom-controls" aria-label="画布缩放控制">
        <button
          type="button"
          title="缩小"
          onClick={() => {
            if (cyRef.current !== null) zoomAroundCenter(cyRef.current, 1 / 1.25);
          }}
        >
          −
        </button>
        <button
          type="button"
          title="放大"
          onClick={() => {
            if (cyRef.current !== null) zoomAroundCenter(cyRef.current, 1.25);
          }}
        >
          +
        </button>
        <button
          type="button"
          title="适应画布"
          onClick={() => {
            cyRef.current?.fit(undefined, 56);
          }}
        >
          适应
        </button>
      </div>
      <CursorOverlay
        store={activityStore}
        cyRef={cyRef}
        containerRef={containerRef}
        registerLayoutSync={registerLayoutSync}
        registerViewportSync={registerViewportSync}
        enabled={showCursors}
        showCrossWorktree={showCrossWorktree}
      />
      <AgentWorkRail store={activityStore} enabled={showCursors} />
    </>
  );
}
