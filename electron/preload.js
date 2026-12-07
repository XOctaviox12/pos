const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('posBridge', {
  ping: () => ipcRenderer.invoke('ping'),
  printTest: (target, opts) => ipcRenderer.invoke('printer:test', target, opts),
  openDrawer: (target) => ipcRenderer.invoke('printer:openDrawer', target),
  printReceipt: (receipt, target, columns) => ipcRenderer.invoke('printer:receipt', receipt, target, columns),
  // Prototipo B (desechable)
  protoCreateSale: (totalCents) => ipcRenderer.invoke('proto:createSale', totalCents),
  protoStats: () => ipcRenderer.invoke('proto:stats'),
  protoSync: () => ipcRenderer.invoke('proto:sync'),
  protoRequeue: () => ipcRenderer.invoke('proto:requeue'),
  catalog: {
    read: (organizationId, branchId) => ipcRenderer.invoke('catalog:read', organizationId, branchId),
    saveCategory: (category, baseUpdatedAt) => ipcRenderer.invoke('catalog:saveCategory', category, baseUpdatedAt),
    saveProduct: (product, branchId, baseUpdatedAt, basePriceUpdatedAt) =>
      ipcRenderer.invoke('catalog:saveProduct', product, branchId, baseUpdatedAt, basePriceUpdatedAt),
    deactivateCategory: (category, baseUpdatedAt) =>
      ipcRenderer.invoke('catalog:deactivateCategory', category, baseUpdatedAt),
    deactivateProduct: (product, branchId, baseUpdatedAt, basePriceUpdatedAt) =>
      ipcRenderer.invoke('catalog:deactivateProduct', product, branchId, baseUpdatedAt, basePriceUpdatedAt),
    pending: (organizationId) => ipcRenderer.invoke('catalog:pending', organizationId),
    removePending: (id) => ipcRenderer.invoke('catalog:removePending', id),
    mergeRemote: (categories, products, prices) =>
      ipcRenderer.invoke('catalog:mergeRemote', categories, products, prices),
  },
  sales: {
    create: (sale) => ipcRenderer.invoke('sales:local:create', sale),
    pending: (organizationId, branchId) => ipcRenderer.invoke('sales:local:pending', organizationId, branchId),
    list: (organizationId, branchId) => ipcRenderer.invoke('sales:local:list', organizationId, branchId),
    markSynced: (saleId, total, change) => ipcRenderer.invoke('sales:local:synced', saleId, total, change),
    markConflict: (saleId, error) => ipcRenderer.invoke('sales:local:conflict', saleId, error),
    discard: (saleId) => ipcRenderer.invoke('sales:local:discard', saleId),
    saveDraft: (draft) => ipcRenderer.invoke('sales:draft:save', draft),
    listDrafts: (organizationId, branchId) => ipcRenderer.invoke('sales:draft:list', organizationId, branchId),
    deleteDraft: (id, organizationId, branchId) =>
      ipcRenderer.invoke('sales:draft:delete', id, organizationId, branchId),
  },
});
