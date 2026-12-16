/** 等待 SIGINT / SIGTERM 或外部 AbortSignal（测试用）；返回时已解绑自己的监听。 */

export function waitForShutdown(signal?: AbortSignal): Promise<void> {
  return new Promise((resolvePromise) => {
    const done = (): void => {
      cleanup();
      resolvePromise();
    };
    const cleanup = (): void => {
      process.off('SIGINT', done);
      process.off('SIGTERM', done);
      signal?.removeEventListener('abort', done);
    };
    if (signal?.aborted === true) {
      resolvePromise();
      return;
    }
    process.once('SIGINT', done);
    process.once('SIGTERM', done);
    signal?.addEventListener('abort', done, { once: true });
  });
}
