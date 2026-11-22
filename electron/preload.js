const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('posBridge', {
  ping: () => ipcRenderer.invoke('ping'),
  printTest: (target, opts) => ipcRenderer.invoke('printer:test', target, opts),
  openDrawer: (target) => ipcRenderer.invoke('printer:openDrawer', target),
  // Prototipo B (desechable)
  protoCreateSale: (totalCents) => ipcRenderer.invoke('proto:createSale', totalCents),
  protoStats: () => ipcRenderer.invoke('proto:stats'),
  protoSync: () => ipcRenderer.invoke('proto:sync'),
  protoRequeue: () => ipcRenderer.invoke('proto:requeue'),
});
