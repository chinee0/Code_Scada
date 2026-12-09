import { describe, expect, it } from 'vitest';

import {
  MAX_ZOOM,
  MIN_ZOOM,
  WHEEL_ZOOM_BASE,
  attachViewportControls,
  computeWheelZoom,
  zoomAroundCenter,
} from './viewport';

/**
 * 视口缩放是纯计算，全部在 node 环境跑（仓库的 vitest 没有 jsdom）。
 * 只把 `window` 通过 deps 注入 mock，就能闭环验证中键平移。
 */

const BASE = { currentZoom: 0.5, deltaMode: 0, minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM } as const;

describe('视口 · 滚轮缩放换算', () => {
  it('Windows 普通滚轮一格 ≈ 1.16×（放大）与 ≈ 1/1.16（缩小）', () => {
    const up = computeWheelZoom({ ...BASE, deltaY: -100 });
    const down = computeWheelZoom({ ...BASE, deltaY: 100 });
    expect(up / BASE.currentZoom).toBeCloseTo(WHEEL_ZOOM_BASE, 5);
    expect(down / BASE.currentZoom).toBeCloseTo(1 / WHEEL_ZOOM_BASE, 5);
    // 一格 16%，五格翻倍——不再是"每格 0.4%、要滚 167 格"
    expect(up / BASE.currentZoom).toBeGreaterThan(1.15);
  });

  it('触控板微幅 deltaY=-10 是平滑微调，不跳变', () => {
    const next = computeWheelZoom({ ...BASE, deltaY: -10 });
    const ratio = next / BASE.currentZoom;
    expect(ratio).toBeGreaterThan(1.005);
    expect(ratio).toBeLessThan(1.03);
  });

  it('deltaMode=1（Firefox 按行，deltaY=-3）与 Chrome 一格同量级', () => {
    const firefox = computeWheelZoom({ ...BASE, deltaY: -3, deltaMode: 1 });
    const chrome = computeWheelZoom({ ...BASE, deltaY: -100, deltaMode: 0 });
    expect(firefox / chrome).toBeCloseTo(1, 1);
    expect(firefox / BASE.currentZoom).toBeGreaterThan(1.1);
  });

  it('deltaMode=2（按页）折算为 300px', () => {
    const page = computeWheelZoom({ ...BASE, deltaY: -1, deltaMode: 2 });
    const pixels = computeWheelZoom({ ...BASE, deltaY: -300, deltaMode: 0 });
    expect(page).toBeCloseTo(pixels, 10);
  });

  it('ctrlKey（触控板捏合）比普通滚轮更灵敏', () => {
    const pinch = computeWheelZoom({ ...BASE, deltaY: -20, ctrlKey: true });
    const wheel = computeWheelZoom({ ...BASE, deltaY: -20 });
    expect(pinch).toBeGreaterThan(wheel);
    expect(pinch).toBeGreaterThan(BASE.currentZoom * 1.05);
  });

  it('极端 deltaY 被限幅，且严格钳制在 [MIN_ZOOM, MAX_ZOOM]', () => {
    const hugeIn = computeWheelZoom({ ...BASE, deltaY: -2000 });
    const hugeOut = computeWheelZoom({ ...BASE, deltaY: 2000 });
    // 限幅 ±3 → 单次最多 1.16^3 ≈ 1.56 倍
    expect(hugeIn / BASE.currentZoom).toBeLessThanOrEqual(Math.pow(WHEEL_ZOOM_BASE, 3) + 1e-9);
    expect(hugeOut / BASE.currentZoom).toBeGreaterThanOrEqual(1 / Math.pow(WHEEL_ZOOM_BASE, 3) - 1e-9);

    expect(computeWheelZoom({ ...BASE, currentZoom: 3.9, deltaY: -2000 })).toBe(MAX_ZOOM);
    expect(computeWheelZoom({ ...BASE, currentZoom: 0.06, deltaY: 2000 })).toBe(MIN_ZOOM);
  });

  it('deltaY === 0 保持原缩放（但仍要钳制）', () => {
    expect(computeWheelZoom({ ...BASE, deltaY: 0 })).toBe(BASE.currentZoom);
    expect(computeWheelZoom({ ...BASE, currentZoom: 99, deltaY: 0 })).toBe(MAX_ZOOM);
    expect(computeWheelZoom({ ...BASE, currentZoom: 0.001, deltaY: 0 })).toBe(MIN_ZOOM);
  });

  it('默认区间就是 0.05 ~ 4（大仓全景缩得出、放大顶得动）', () => {
    expect(computeWheelZoom({ currentZoom: 0.5, deltaY: -2000 })).toBeLessThanOrEqual(MAX_ZOOM);
    expect(computeWheelZoom({ currentZoom: 0.06, deltaY: 2000 })).toBe(MIN_ZOOM);
    expect(MIN_ZOOM).toBe(0.05);
    expect(MAX_ZOOM).toBe(4);
  });
});

describe('视口 · 中键平移（mock 事件闭环）', () => {
  interface FakeContainer {
    addEventListener(type: string, handler: (event: never) => void, options?: unknown): void;
    removeEventListener(type: string, handler: (event: never) => void, options?: unknown): void;
    getBoundingClientRect(): { left: number; top: number; width: number; height: number };
    classList: { add(name: string): void; remove(name: string): void };
    readonly classes: Set<string>;
    readonly handlers: Map<string, Array<(event: never) => void>>;
    emit(type: string, event: unknown): void;
  }

  function makeContainer(): FakeContainer {
    const handlers = new Map<string, Array<(event: never) => void>>();
    const classes = new Set<string>();
    return {
      handlers,
      classes,
      addEventListener(type, handler) {
        const list = handlers.get(type) ?? [];
        list.push(handler);
        handlers.set(type, list);
      },
      removeEventListener(type, handler) {
        const list = handlers.get(type) ?? [];
        handlers.set(
          type,
          list.filter((item) => item !== handler),
        );
      },
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 800, height: 600 }),
      classList: {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
      },
      emit(type, event) {
        for (const handler of handlers.get(type) ?? []) (handler as (value: unknown) => void)(event);
      },
    };
  }

  function makeWindow() {
    const handlers = new Map<string, Array<(event: never) => void>>();
    return {
      handlers,
      addEventListener(type: string, handler: (event: never) => void) {
        const list = handlers.get(type) ?? [];
        list.push(handler);
        handlers.set(type, list);
      },
      removeEventListener(type: string, handler: (event: never) => void) {
        const list = handlers.get(type) ?? [];
        handlers.set(
          type,
          list.filter((item) => item !== handler),
        );
      },
      emit(type: string, event: unknown) {
        for (const handler of handlers.get(type) ?? []) (handler as (value: unknown) => void)(event);
      },
    };
  }

  function makeCy() {
    const pans: Array<{ x: number; y: number }> = [];
    const zooms: Array<{ level?: number }> = [];
    let zoomLevel = 0.5;
    return {
      pans,
      zooms,
      zoom(argument?: { level?: number; renderedPosition?: { x: number; y: number } }) {
        if (argument === undefined) return zoomLevel;
        if (argument.level !== undefined) zoomLevel = argument.level;
        zooms.push(argument);
        return zoomLevel;
      },
      minZoom: () => MIN_ZOOM,
      maxZoom: () => MAX_ZOOM,
      width: () => 800,
      height: () => 600,
      panBy: (delta: { x: number; y: number }) => {
        pans.push(delta);
      },
    };
  }

  it('中键按下 → 移动 → 松开：1:1 panBy，且按下时 preventDefault/stopPropagation', () => {
    const container = makeContainer();
    const win = makeWindow();
    const cy = makeCy();
    const detach = attachViewportControls(container as never, cy as never, { win: win as never });

    let prevented = 0;
    let stopped = 0;
    const event = (button: number, clientX: number, clientY: number) => ({
      button,
      clientX,
      clientY,
      preventDefault: () => {
        prevented += 1;
      },
      stopPropagation: () => {
        stopped += 1;
      },
    });

    container.emit('mousedown', event(1, 100, 100));
    expect(prevented).toBe(1);
    expect(stopped).toBe(1);
    expect(container.classes.has('is-panning')).toBe(true);

    win.emit('mousemove', event(0, 130, 90));
    expect(cy.pans).toEqual([{ x: 30, y: -10 }]);

    win.emit('mouseup', {});
    expect(container.classes.has('is-panning')).toBe(false);

    // 松开后再移动不应继续平移
    win.emit('mousemove', event(0, 200, 200));
    expect(cy.pans).toHaveLength(1);

    detach();
  });

  it('非中键（左键 button=0）不拦截、不进入平移', () => {
    const container = makeContainer();
    const win = makeWindow();
    const cy = makeCy();
    const detach = attachViewportControls(container as never, cy as never, { win: win as never });

    let prevented = 0;
    container.emit('mousedown', {
      button: 0,
      clientX: 10,
      clientY: 10,
      preventDefault: () => {
        prevented += 1;
      },
      stopPropagation: () => undefined,
    });
    expect(prevented).toBe(0);
    expect(container.classes.has('is-panning')).toBe(false);

    win.emit('mousemove', { button: 0, clientX: 50, clientY: 50, preventDefault: () => undefined });
    expect(cy.pans).toEqual([]);

    detach();
  });

  it('滚轮以指针位置为中心缩放，且 preventDefault', () => {
    const container = makeContainer();
    const win = makeWindow();
    const cy = makeCy();
    const detach = attachViewportControls(container as never, cy as never, { win: win as never });

    let prevented = 0;
    container.emit('wheel', {
      deltaY: -100,
      deltaMode: 0,
      ctrlKey: false,
      clientX: 410,
      clientY: 320,
      preventDefault: () => {
        prevented += 1;
      },
    });

    expect(prevented).toBe(1);
    expect(cy.zooms).toHaveLength(1);
    const first = cy.zooms[0] as { level?: number; renderedPosition?: { x: number; y: number } };
    // 锚点 = client 坐标 - 容器左上角
    expect(first.renderedPosition).toEqual({ x: 400, y: 300 });
    expect(first.level).toBeCloseTo(0.5 * WHEEL_ZOOM_BASE, 5);

    detach();
  });

  it('blur 兜底：拖出窗口松手不会"粘住"', () => {
    const container = makeContainer();
    const win = makeWindow();
    const cy = makeCy();
    const detach = attachViewportControls(container as never, cy as never, { win: win as never });

    container.emit('mousedown', {
      button: 1,
      clientX: 0,
      clientY: 0,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    expect(container.classes.has('is-panning')).toBe(true);
    win.emit('blur', {});
    expect(container.classes.has('is-panning')).toBe(false);

    detach();
  });

  it('detach 之后事件不再生效', () => {
    const container = makeContainer();
    const win = makeWindow();
    const cy = makeCy();
    const detach = attachViewportControls(container as never, cy as never, { win: win as never });
    detach();

    container.emit('wheel', {
      deltaY: -100,
      deltaMode: 0,
      clientX: 1,
      clientY: 1,
      preventDefault: () => undefined,
    });
    container.emit('mousedown', {
      button: 1,
      clientX: 0,
      clientY: 0,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    win.emit('mousemove', { button: 0, clientX: 99, clientY: 99, preventDefault: () => undefined });

    expect(cy.zooms).toEqual([]);
    expect(cy.pans).toEqual([]);
  });

  it('zoomAroundCenter 以视口中心为锚点并钳制', () => {
    const cy = makeCy();
    zoomAroundCenter(cy as never, 1.25);
    const first = cy.zooms[0] as { level?: number; renderedPosition?: { x: number; y: number } };
    expect(first.renderedPosition).toEqual({ x: 400, y: 300 });
    expect(first.level).toBeCloseTo(0.625, 5);

    // 顶到上限后不再增长
    zoomAroundCenter(cy as never, 1000);
    const last = cy.zooms[cy.zooms.length - 1] as { level?: number };
    expect(last.level).toBe(MAX_ZOOM);
  });
});
