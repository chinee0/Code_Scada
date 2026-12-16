/**
 * 导航状态：L1/L2/L3 + 视图范围 + 四个显示开关。
 *
 * 这里只存"看什么"，不存"数据是什么"（那是 `useScadaSession`）也不存"对比谁"（`useVersionCompare`）。
 *
 * `viewScope` 的取值原则：L2 → L3 只是打开详情面板，**画布范围不变**，所以键必须保持不变。
 * 层名不进 graph 的依赖——否则在全景/对比里先后点不同层的文件会触发重排，视角被弹回去。
 */

import { useCallback, useState } from 'react';

import type { ApiState } from '../drivers/api-types';
import { L1 } from '../drivers/level';
import type { Level } from '../drivers/level';
import type { LayoutDirection } from '../graph/layout';

export type DrawerView = 'journal' | 'version';
export type MainView = 'layered' | 'all';

export interface Navigation {
  readonly level: Level;
  readonly view: MainView;
  readonly selectedId: string | null;
  readonly onlyChanged: boolean;
  readonly direction: LayoutDirection;
  readonly showTypeOnly: boolean;
  readonly drawerTab: DrawerView | null;
  readonly setLevel: (level: Level) => void;
  readonly setSelectedId: (id: string | null) => void;
  /** 整体切换主视图（L1 / 全景），同时回到首屏。 */
  readonly setView: (view: MainView) => void;
  readonly setDrawerTab: (tab: DrawerView | null) => void;
  readonly toggleOnlyChanged: () => void;
  readonly toggleDirection: () => void;
  readonly toggleTypeOnly: () => void;
  /** 在分层/全景之间切换，并回到首屏。 */
  readonly toggleView: () => void;
  /** 点节点：进层 / 打开文件详情 / 仅聚焦，三种去向都只改导航态。 */
  readonly selectNode: (current: ApiState | null, isComparing: boolean, id: string) => void;
  readonly openFile: (layer: string, path: string) => void;
  /** 只重置"看哪里"，不动对比状态（对比由调用方清理）。 */
  readonly resetToL1: () => void;
  readonly openDrawer: (tab: DrawerView) => void;
}

export function useNavigation(): Navigation {
  const [level, setLevel] = useState<Level>(L1);
  const [view, setViewState] = useState<MainView>('layered');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [direction, setDirection] = useState<LayoutDirection>('RIGHT');
  const [showTypeOnly, setShowTypeOnly] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerView | null>(null);

  const selectNode = useCallback(
    (current: ApiState | null, isComparing: boolean, id: string) => {
      if (current === null) return;
      if (id.startsWith('layer:')) {
        // 只有"分层视图第一屏"点层才有意义钻进去；全景/对比里点层只聚焦，不改变画布范围。
        if (!isComparing && view === 'layered' && level.kind === 'L1') {
          setLevel({ kind: 'L2', layer: id.slice('layer:'.length) });
          setSelectedId(null);
        }
        return;
      }
      if (id.startsWith('dir:')) return; // 子目录包裹块：只聚焦
      if (id.startsWith('file:')) {
        const path = id.slice('file:'.length);
        setLevel({ kind: 'L3', layer: current.projection.fileLayer[path] ?? '_', path });
        setSelectedId(id);
      }
    },
    [view, level.kind],
  );

  const openFile = useCallback((layer: string, path: string) => {
    setLevel({ kind: 'L3', layer, path });
    setSelectedId(`file:${path}`);
  }, []);

  const resetToL1 = useCallback(() => {
    setViewState('layered');
    setLevel(L1);
    setSelectedId(null);
  }, []);

  const setView = useCallback((next: MainView) => {
    setViewState(next);
    setLevel(L1);
    setSelectedId(null);
  }, []);

  const toggleView = useCallback(() => {
    setViewState((current) => (current === 'all' ? 'layered' : 'all'));
    setLevel(L1);
    setSelectedId(null);
  }, []);

  const toggleOnlyChanged = useCallback(() => setOnlyChanged((value) => !value), []);
  const toggleTypeOnly = useCallback(() => setShowTypeOnly((value) => !value), []);
  const toggleDirection = useCallback(
    () => setDirection((current) => (current === 'RIGHT' ? 'DOWN' : 'RIGHT')),
    [],
  );
  const openDrawer = useCallback(
    (tab: DrawerView) => setDrawerTab((current) => (current === tab ? null : tab)),
    [],
  );

  return {
    level,
    view,
    selectedId,
    onlyChanged,
    direction,
    showTypeOnly,
    drawerTab,
    setLevel,
    setSelectedId,
    setView,
    setDrawerTab,
    toggleOnlyChanged,
    toggleDirection,
    toggleTypeOnly,
    toggleView,
    resetToL1,
    selectNode,
    openFile,
    openDrawer,
  };
}
