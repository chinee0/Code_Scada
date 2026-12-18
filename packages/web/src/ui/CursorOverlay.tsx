/**
 * GPU 合成协作光标叠加层（v0.9-B）。
 *
 * 性能三原则：
 * 1. 只订阅 ActivityStore（外部轻量源），绝不进入 AppShell/Canvas 的 React 渲染路径；
 * 2. 无活跃租约或总开关关闭时返回 null：0 DOM、0 监听、0 rAF；
 * 3. pan/zoom/resize 不经 React state：单帧 rAF 合批后直接写 DOM `style.transform`。
 */
import type { Core } from 'cytoscape';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { CSSProperties, RefObject } from 'react';

import type { ApiActivitySnapshot } from '../drivers/activity-types';
import { computeCursorPositions } from '../graph/cursor-layout';
import type { CursorPlacement } from '../graph/cursor-layout';
import type { ActivityStore } from '../session/activity-store';

export interface CursorOverlayProps {
  readonly store: ActivityStore;
  readonly cyRef: RefObject<Core | null>;
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly registerLayoutSync: (fn: () => void) => () => void;
  readonly registerViewportSync: (fn: () => void) => () => void;
  readonly enabled: boolean;
  readonly showCrossWorktree?: boolean;
}

function layoutFor(
  cy: Core | null,
  container: HTMLDivElement | null,
  snapshot: ApiActivitySnapshot,
  showCrossWorktree: boolean,
): CursorPlacement[] {
  const width = container?.clientWidth ?? cy?.width() ?? 0;
  const height = container?.clientHeight ?? cy?.height() ?? 0;
  return computeCursorPositions({
    leases: snapshot.leases,
    conflicts: snapshot.conflicts,
    showCrossWorktree,
    viewport: { width, height },
    boxOf: (nodeId) => {
      if (cy === null) return null;
      const node = cy.getElementById(nodeId);
      if (node.length === 0) return null;
      const box = node.renderedBoundingBox();
      return { x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2 };
    },
  });
}

function transformOf(x: number, y: number): string {
  return `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
}

export function CursorOverlay(props: CursorOverlayProps) {
  const { store, cyRef, containerRef, registerLayoutSync, registerViewportSync, enabled } = props;
  const showCross = props.showCrossWorktree !== false;
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const showCrossRef = useRef(showCross);
  showCrossRef.current = showCross;
  const layerRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const labelRefs = useRef<Map<string, HTMLSpanElement>>(new Map());
  const rafRef = useRef<number | null>(null);
  const panTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visibleLeases = showCross
    ? snapshot.leases
    : snapshot.leases.filter((lease) => lease.worktree === undefined || lease.worktree === null);
  const testSessions = new Set(
    (snapshot.work ?? [])
      .filter(
        (item) =>
          (showCross || item.worktree === undefined || item.worktree === null) &&
          (item.stage === 'writing-test' || item.stage === 'running-test'),
      )
      .map((item) => item.sessionId),
  );
  const active = enabled && visibleLeases.length > 0;
  const positions = active ? layoutFor(cyRef.current, containerRef.current, snapshot, showCross) : [];

  const syncPositions = useCallback((): void => {
    const current = layoutFor(cyRef.current, containerRef.current, snapshotRef.current, showCrossRef.current);
    const bySession = new Map(current.map((item) => [item.sessionId, item]));
    for (const [sessionId, element] of itemRefs.current) {
      const item = bySession.get(sessionId);
      if (item === undefined) {
        element.style.opacity = '0';
        continue;
      }
      element.style.transform = transformOf(item.x, item.y);
      element.style.opacity = item.visible && !item.offCanvas ? '1' : '0';
      element.style.display = item.offCanvas ? 'none' : '';
      const label = labelRefs.current.get(sessionId);
      if (label !== undefined && label.textContent !== item.label) label.textContent = item.label;
    }
  }, [containerRef, cyRef]);

  // 事件 ①：snapshot 更新后立即对齐一次（CSS transition 负责平滑滑行到新位置）。
  useEffect(() => {
    if (!active) return undefined;
    syncPositions();
    return undefined;
  }, [active, snapshot, showCross, syncPositions]);

  // 事件 ②：pan/zoom/resize 单帧 rAF 合批；拖动期间关过渡，松手 120ms 后恢复。
  useEffect(() => {
    if (!active) return undefined;
    const onViewport = (): void => {
      layerRef.current?.classList.add('is-panning');
      if (panTimerRef.current !== null) clearTimeout(panTimerRef.current);
      panTimerRef.current = setTimeout(() => {
        panTimerRef.current = null;
        layerRef.current?.classList.remove('is-panning');
      }, 120);
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        syncPositions();
      });
    };
    const unregister = registerViewportSync(onViewport);
    return () => {
      unregister();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (panTimerRef.current !== null) {
        clearTimeout(panTimerRef.current);
        panTimerRef.current = null;
      }
      layerRef.current?.classList.remove('is-panning');
    };
  }, [active, registerViewportSync, syncPositions]);

  // 事件 ③：ELK apply() 完成后立即重对齐（不经过 setState）。
  useEffect(() => {
    if (!active) return undefined;
    return registerLayoutSync(syncPositions);
  }, [active, registerLayoutSync, syncPositions]);

  if (!active) return null;
  return (
    <div className="cursor-layer" aria-hidden="true" ref={layerRef}>
      {positions.map((item) => {
        const style = {
          transform: transformOf(item.x, item.y),
          opacity: item.visible && !item.offCanvas ? 1 : 0,
          display: item.offCanvas ? 'none' : undefined,
          '--cursor-color': item.color,
        } as CSSProperties;
        return (
          <div
            key={item.sessionId}
            ref={(element) => {
              if (element === null) itemRefs.current.delete(item.sessionId);
              else itemRefs.current.set(item.sessionId, element);
            }}
            className={`cursor-item${item.crossWorktree ? ' is-cross-worktree' : ''}${item.conflict ? ' is-conflict' : ''}${item.phase === 'saved' ? ' is-saved' : ''}${testSessions.has(item.sessionId) ? ' is-test' : ''}`}
            data-session={item.sessionId}
            data-conflict={item.conflict ? 'true' : 'false'}
            data-cross-worktree={item.crossWorktree ? 'true' : 'false'}
            data-worktree-branch={item.worktreeBranch ?? undefined}
            data-phase={item.phase}
            style={style}
          >
            <svg
              className="cursor-pointer"
              width="14"
              height="14"
              viewBox="0 0 14 14"
              aria-hidden="true"
            >
              <path
                d="M0 0 L0 11.5 L3.2 8.6 L5.5 13.2 L7.7 12.1 L5.4 7.7 L9.6 7.7 Z"
                fill={item.color}
                stroke="rgba(11,15,20,0.9)"
                strokeWidth="1"
              />
            </svg>
            <span className="cursor-pill">
              {testSessions.has(item.sessionId) ? (
                <span className="cursor-test">TEST </span>
              ) : null}
              <span
                className="cursor-label"
                ref={(element) => {
                  if (element === null) labelRefs.current.delete(item.sessionId);
                  else labelRefs.current.set(item.sessionId, element);
                }}
              >
                {item.label}
              </span>
              {item.conflict ? (
                <span className="cursor-conflict">
                  {item.worktreeConflict ? ' ⚡ 跨分支冲突' : ' ⚡ 冲突'}
                </span>
              ) : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}
