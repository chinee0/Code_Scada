/** 画布上的面包屑与空态提示（从 AppShell 拆出控制行数）。 */

import type { Navigation } from '../session/useNavigation';
import type { CompareState } from '../session/useVersionCompare';

export function CanvasOverlay(props: {
  readonly nav: Navigation;
  readonly compare: CompareState | null;
  readonly isComparing: boolean;
  readonly goL1: () => void;
  readonly emptyGraph: boolean;
  readonly noDepsHint: boolean;
  readonly onlyChanged: boolean;
}) {
  const nav = props.nav;
  const compare = props.compare;
  const currentLayer = nav.level.kind === 'L1' ? null : nav.level.layer;
  const currentPath = nav.level.kind === 'L3' ? nav.level.path : null;
  return (
    <>
      <div className="breadcrumb">
        <button type="button" onClick={props.goL1}>
          实时 L1
        </button>
        {compare === null ? null : (
          <>
            <span className="seg">›</span>
            <span className="seg">对比 {compare.ref}</span>
          </>
        )}
        {compare !== null || nav.view === 'all' ? (
          <>
            <span className="seg">›</span>
            <span className="seg">全景文件</span>
          </>
        ) : null}
        {!props.isComparing && nav.view === 'layered' && currentLayer !== null ? (
          <>
            <span className="seg">›</span>
            <button
              type="button"
              onClick={() => {
                nav.setLevel({ kind: 'L2', layer: currentLayer });
                nav.setSelectedId(null);
              }}
            >
              {currentLayer}
            </button>
          </>
        ) : null}
        {!props.isComparing && nav.view === 'layered' && currentPath !== null ? (
          <>
            <span className="seg">›</span>
            <span className="seg">{currentPath.slice(currentPath.lastIndexOf('/') + 1)}</span>
          </>
        ) : null}
      </div>
      {props.emptyGraph ? (
        <div className="canvas-hint">
          {props.onlyChanged ? '没有变化，也没有告警 —— 这就是稳态。' : '没有可显示的结构。'}
        </div>
      ) : props.noDepsHint ? (
        <div className="canvas-hint">未发现文件间 ES import 依赖，仅检测到外部包或未解析引用。</div>
      ) : null}
    </>
  );
}
