/**
 * 浏览器剪贴板封装（`web-drivers` 层，零上游依赖）。
 *
 * 两个理由单独成文件：
 * 1. `ui/` 里不许出现裸 `fetch`，但**剪贴板是宿主能力**，同一份实现被 Mermaid 浮层与
 *    拟修改面板同时需要——复制两份就会出现"一处能复制、另一处不能"的漂移。
 * 2. `navigator.clipboard` 在非安全上下文（`http://192.168.*`）里根本不存在，
 *    必须有 `execCommand` 兜底；这段兜底代码放进组件里会淹没视图逻辑。
 */

/** 粘给 AI 的形态：带 ```mermaid 围栏，模型能直接认出来。 */
export function fencedMermaid(code: string): string {
  return `\`\`\`mermaid\n${code.replace(/\n+$/, '')}\n\`\`\``;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 非安全上下文 / 无剪贴板权限时的兜底：临时 textarea + execCommand。
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(area);
      return ok;
    } catch {
      return false;
    }
  }
}
