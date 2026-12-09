/**
 * 布局 Worker：薄壳。真正的计算在 `elk-layout.ts`（纯函数，可被 Node 单测直接驱动）。
 *
 * 保持 Worker 只做三件事：收消息 → 调 `computeElkLayout` → 发消息。
 */

import { computeElkLayout } from './elk-layout';
import type { LayoutRequest, LayoutResponse } from './layout';

self.onmessage = async (event: MessageEvent<LayoutRequest>): Promise<void> => {
  const request = event.data;
  try {
    const response = await computeElkLayout(request);
    self.postMessage(response);
  } catch (error) {
    // 布局失败不能让画面空着：回报空坐标，主线程会退回网格布局。
    const response: LayoutResponse = { requestId: request.requestId, positions: {}, edgeRoutes: {} };
    self.postMessage(response);
    console.error('[layout worker] elk 布局失败', error);
  }
};
