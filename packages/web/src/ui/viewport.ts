/**
 * 画布视口接管：滚轮缩放、中键平移、`+/-/适应` 控件。
 *
 * 为什么不用 Cytoscape 自带滚轮：
 * - 它的 `wheelSensitivity` 乘在**已经归一化过**的 delta 上（单格约 -0.012），
 *   设 0.15 后一格只缩放 0.4%，放大一倍要滚 167 格，还会在控制台打 warn；
 * - 它不处理鼠标中键（`which === 2` 没有任何分支），而且会抢先 `preventDefault()` 吃掉事件。
 *
 * 所以这里用原生事件接管：滚轮以**指针位置**为中心缩放，中键 1:1 平移。
 * 缩放计算是纯函数（`computeWheelZoom`），零 DOM 依赖，可在 node 环境直接单测。
 */

import type { Core } from 'cytoscape';

/** 大仓全景需要缩得很小；放大上限给到 4 倍才够看清单个文件。 */
export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 4;

/** 一格滚轮的放大倍数。1.16 约等于"5 格翻倍"，手感接近 VS Code 的默认值。 */
export const WHEEL_ZOOM_BASE = 1.16;

export interface WheelZoomInput {
  readonly currentZoom: number;
  readonly deltaY: number;
  /** DOM `WheelEvent.deltaMode`：0 像素 / 1 行 / 2 页。 */
  readonly deltaMode?: number;
  readonly ctrlKey?: boolean;
  readonly minZoom?: number;
  readonly maxZoom?: number;
}

function clampZoom(value: number, minZoom: number, maxZoom: number): number {
  return Math.min(maxZoom, Math.max(minZoom, value));
}

/**
 * 滚轮 → 新缩放级别。
 *
 * - `deltaMode` 先统一折算成像素：行 × 33、页 × 300（Firefox 的 `deltaY` 常是 ±3 行）；
 * - 触控板捏合会带 `ctrlKey`，用更小的除数（40）提高灵敏度；
 * - 单次步进限幅 ±3，快速连滚不会一次飞出；最终严格钳制在 `[min, max]`。
 */
export function computeWheelZoom(input: WheelZoomInput): number {
  const minZoom = input.minZoom ?? MIN_ZOOM;
  const maxZoom = input.maxZoom ?? MAX_ZOOM;

  if (input.deltaY === 0) return clampZoom(input.currentZoom, minZoom, maxZoom);

  const deltaMode = input.deltaMode ?? 0;
  const deltaPx = deltaMode === 1 ? input.deltaY * 33 : deltaMode === 2 ? input.deltaY * 300 : input.deltaY;

  const divisor = input.ctrlKey === true ? 40 : 100;
  const step = Math.max(-3, Math.min(3, -deltaPx / divisor));
  const raw = input.currentZoom * Math.pow(WHEEL_ZOOM_BASE, step);
  return clampZoom(raw, minZoom, maxZoom);
}

/** 以视口中心为锚点缩放（`+` / `-` 按钮用）。 */
export function zoomAroundCenter(cy: Core, factor: number): void {
  const level = clampZoom(cy.zoom() * factor, cy.minZoom(), cy.maxZoom());
  cy.zoom({
    level,
    renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
  });
}

export interface ViewportDeps {
  /** 注入 window（node 单测用）；不传则取全局 window，取不到就只做容器级监听。 */
  readonly win?: Window | null;
}

/**
 * 接管画布视口事件。
 *
 * @returns 清理函数：卸掉全部监听器并清掉 `is-panning`（必须早于 `cy.destroy()` 调用）。
 */
export function attachViewportControls(
  container: HTMLElement,
  cy: Core,
  deps: ViewportDeps = {},
): () => void {
  const win: Window | null =
    deps.win !== undefined
      ? deps.win
      : typeof window === 'undefined'
        ? null
        : (window as unknown as Window);

  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    if (event.deltaY === 0) return;

    const rect = container.getBoundingClientRect();
    const next = computeWheelZoom({
      currentZoom: cy.zoom(),
      deltaY: event.deltaY,
      deltaMode: event.deltaMode ?? 0,
      ctrlKey: event.ctrlKey ?? false,
      minZoom: cy.minZoom(),
      maxZoom: cy.maxZoom(),
    });
    // 以鼠标指针所在位置为中心缩放；cy.zoom() 不受 userZoomingEnabled 影响。
    cy.zoom({
      level: next,
      renderedPosition: { x: event.clientX - rect.left, y: event.clientY - rect.top },
    });
  };
  container.addEventListener('wheel', onWheel, { passive: false });

  let panning = false;
  let lastX = 0;
  let lastY = 0;

  /**
   * 中键平移：**必须用捕获阶段**。
   * Cytoscape 在冒泡阶段挂了 mousedown，且会先 `preventDefault()` 吃掉事件；
   * 捕获阶段先拿到，才能拦下中键而不打扰它的左键逻辑。
   */
  const onMouseDown = (event: MouseEvent): void => {
    if (event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    panning = true;
    lastX = event.clientX;
    lastY = event.clientY;
    container.classList.add('is-panning');
  };
  container.addEventListener('mousedown', onMouseDown, true);

  /** 中键在浏览器里还有"自动滚动/打开链接"等附加行为，一并吃掉。 */
  const onAuxClick = (event: MouseEvent): void => {
    if (event.button === 1) event.preventDefault();
  };
  container.addEventListener('auxclick', onAuxClick);

  const onMouseMove = (event: MouseEvent): void => {
    if (!panning) return;
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    cy.panBy({ x: dx, y: dy });
  };

  const onMouseUp = (): void => {
    if (!panning) return;
    panning = false;
    container.classList.remove('is-panning');
  };

  if (win !== null) {
    win.addEventListener('mousemove', onMouseMove);
    win.addEventListener('mouseup', onMouseUp);
    // 拖出窗口再松手：mouseup 收不到，只能用 blur 兜底，否则会"粘住"。
    win.addEventListener('blur', onMouseUp);
  }

  return () => {
    container.removeEventListener('wheel', onWheel);
    container.removeEventListener('mousedown', onMouseDown, true);
    container.removeEventListener('auxclick', onAuxClick);
    if (win !== null) {
      win.removeEventListener('mousemove', onMouseMove);
      win.removeEventListener('mouseup', onMouseUp);
      win.removeEventListener('blur', onMouseUp);
    }
    container.classList.remove('is-panning');
    panning = false;
  };
}
