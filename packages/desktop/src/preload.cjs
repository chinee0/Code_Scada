// 必须保持 CommonJS：sandbox + contextIsolation 下只暴露这层通用能力。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('__CODE_SCADA_HOST__', {
  pickDirectory: () => ipcRenderer.invoke('scada:pickDirectory'),
  openInEditor: (target) => ipcRenderer.invoke('scada:openInEditor', target),
});
