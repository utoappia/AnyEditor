import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('frameAPI', {
  /** Ask main to spawn a fresh WebContentsView-backed tab for the
   *  given file. Returns the assigned tab id once the tab is registered. */
  createTab: (opts: { fileType: string; fileName: string; path?: string; bytes: Uint8Array; snapshot?: unknown }) =>
    ipcRenderer.invoke('frame:create-tab', opts),
  /** Switch which of this frame's out-of-process tabs is visible.
   *  Passing null hides all of them (used when an in-process tab is
   *  active during the migration). */
  activateTab: (tabId: string | null) => ipcRenderer.send('frame:activate-tab', tabId),
  /** Destroy the tab + its renderer process. */
  closeTab: (tabId: string) => ipcRenderer.send('frame:close-tab', tabId),
  /** Listen for tab title changes pushed up from a tab renderer. */
  onTabRenamed: (cb: (event: any, payload: { id: string; name: string }) => void) =>
    ipcRenderer.on('frame:tab-renamed', cb),
  /** Listen for tab dirty-state changes. */
  onTabDirty: (cb: (event: any, payload: { id: string; dirty: boolean }) => void) =>
    ipcRenderer.on('frame:tab-dirty', cb),
  /** Ask main to move this tab's WebContentsView to whichever window
   *  the cursor is currently over, spawning a fresh window if none.
   *  Returns once the move (and possibly the new window's load) is
   *  complete. */
  detachTabToWindow: (params: { tabId: string; screenX: number; screenY: number }) =>
    ipcRenderer.invoke('frame:detach-tab-to-window', params),
  /** Listen for "your tab is leaving" — fired on the source frame when
   *  the user dragged a tab out into a different window. The frame
   *  should remove the entry from its tab strip. */
  onTabRemoved: (cb: (event: any, payload: { id: string }) => void) =>
    ipcRenderer.on('frame:tab-removed', cb),
  /** Listen for "a tab just landed here" — fired on the target frame
   *  when a tab was dragged into it. The frame should add an entry
   *  to its tab strip and make it active. */
  onTabArrived: (cb: (event: any, payload: { id: string; fileName: string; fileType: string; path?: string }) => void) =>
    ipcRenderer.on('frame:tab-arrived', cb),
  /** Forward a menu accelerator to an out-of-process tab's renderer. */
  runCommandOnTab: (tabId: string, command: string) =>
    ipcRenderer.send('frame:run-tab-command', tabId, command),
});

contextBridge.exposeInMainWorld('electronAPI', {
  /** Resolve an absolute filesystem path for a File from a drag-drop
   *  event. Electron 32+ stopped populating file.path for security;
   *  webUtils.getPathForFile is the replacement. */
  getPathForFile: (file: File) => {
    try { return webUtils.getPathForFile(file); } catch { return ''; }
  },
  openFile: () => ipcRenderer.invoke('dialog:openFile'),
  openAnyFile: () => ipcRenderer.invoke('dialog:openAnyFile'),
  saveFileDialog: (
    defaultPath?: string,
    filters?: Array<{ name: string; extensions: string[] }>,
  ) => ipcRenderer.invoke('dialog:saveFile', defaultPath, filters),
  saveFile: (filePath: string, data: Uint8Array) => ipcRenderer.invoke('file:save', filePath, data),
  readFile: (filePath: string) => ipcRenderer.invoke('file:read', filePath),
  print: (data?: Uint8Array) => ipcRenderer.invoke('app:print', data),
  openExternal: (url: string) => ipcRenderer.invoke('app:openExternal', url),
  /**
   * Write `data` to a temp file named `fileName` and open it with the OS
   * default application. Used to "open" a PDF attachment.
   */
  openAttachment: (fileName: string, data: Uint8Array) =>
    ipcRenderer.invoke('app:openAttachment', fileName, data),
  encryptPdf: (
    inputBytes: Uint8Array,
    outputPath: string,
    userPassword: string,
    ownerPassword: string,
    keyLength?: 40 | 128 | 256,
    cipherMode?: 'AESV3' | 'AESV4',
    enableIntegrity?: boolean,
  ) => ipcRenderer.invoke('app:encryptPdf', inputBytes, outputPath, userPassword, ownerPassword, keyLength, cipherMode, enableIntegrity),
  verifySignatures: (pdfBytes: Uint8Array) => ipcRenderer.invoke('app:verifySignatures', pdfBytes),
  decryptPdf: (pdfBytes: Uint8Array, password: string, ownerPassword?: string) =>
    ipcRenderer.invoke('app:decryptPdf', pdfBytes, password, ownerPassword),
  signPdf: (
    pdfBytes: Uint8Array,
    pkcs12Bytes: Uint8Array,
    password: string,
    options?: { reason?: string; location?: string; name?: string; contactInfo?: string },
  ) => ipcRenderer.invoke('app:signPdf', pdfBytes, pkcs12Bytes, password, options),
  createPkcs12: (
    identity: { commonName: string; organization?: string; organizationalUnit?: string; countryName?: string; emailAddress?: string },
    password: string,
    validityDays?: number,
  ) => ipcRenderer.invoke('app:createPkcs12', identity, password, validityDays),
  flattenViewToPdf: () => ipcRenderer.invoke('app:flattenViewToPdf'),
  embedAttachmentsInPdf: (
    pdfBytes: Uint8Array,
    attachments: Array<{
      filename: string;
      bytes: Uint8Array;
      rect: { x: number; y: number; width: number; height: number };
    }>,
  ) => ipcRenderer.invoke('app:embedAttachmentsInPdf', pdfBytes, attachments),
  capturePageRegion: (rect: { x: number; y: number; width: number; height: number }) =>
    ipcRenderer.invoke('app:capturePageRegion', rect),
  sendMailWithAttachment: (args: {
    to: string;
    subject: string;
    body: string;
    attachmentBytes: Uint8Array;
    attachmentFileName: string;
  }) => ipcRenderer.invoke('app:sendMailWithAttachment', args),
  pkcs11Detect: (modulePath: string) => ipcRenderer.invoke('app:pkcs11Detect', modulePath),
  pkcs11Sign: (
    modulePath: string,
    slotId: string,
    certHandle: string,
    pin: string,
    dataDigest: Uint8Array,
    digestAlg?: 'sha256' | 'sha384' | 'sha512',
  ) => ipcRenderer.invoke('app:pkcs11Sign', modulePath, slotId, certHandle, pin, dataDigest, digestAlg),
  checkConformance: (pdfBytes: Uint8Array) => ipcRenderer.invoke('app:checkConformance', pdfBytes),
  getSecurityInfo: (pdfBytes: Uint8Array) => ipcRenderer.invoke('app:getSecurityInfo', pdfBytes),
  upgradeToLTV: (pdfBytes: Uint8Array) => ipcRenderer.invoke('app:upgradeToLTV', pdfBytes),
  addDocumentTimestamp: (pdfBytes: Uint8Array, options?: { tsaUrl?: string }) => ipcRenderer.invoke('app:addDocumentTimestamp', pdfBytes, options),

  // Menu event listeners
  onMenuOpen: (callback: () => void) => ipcRenderer.on('menu:open', callback),
  onMenuSave: (callback: () => void) => ipcRenderer.on('menu:save', callback),
  onMenuSaveAs: (callback: () => void) => ipcRenderer.on('menu:save-as', callback),
  onMenuExportEncrypted: (callback: () => void) => ipcRenderer.on('menu:export-encrypted', callback),
  onMenuExportFlat: (callback: () => void) => ipcRenderer.on('menu:export-flat', callback),
  onMenuPrint: (callback: () => void) => ipcRenderer.on('menu:print', callback),
  onMenuFind: (callback: () => void) => ipcRenderer.on('menu:find', callback),
  onMenuZoomIn: (callback: () => void) => ipcRenderer.on('menu:zoom-in', callback),
  onMenuZoomOut: (callback: () => void) => ipcRenderer.on('menu:zoom-out', callback),
  onMenuFitWidth: (callback: () => void) => ipcRenderer.on('menu:fit-width', callback),
  onMenuFitPage: (callback: () => void) => ipcRenderer.on('menu:fit-page', callback),
  onMenuToggleSidebar: (callback: () => void) => ipcRenderer.on('menu:toggle-sidebar', callback),
  onMenuRotateCW: (callback: () => void) => ipcRenderer.on('menu:rotate-cw', callback),
  onMenuRotateCCW: (callback: () => void) => ipcRenderer.on('menu:rotate-ccw', callback),
  onMenuFirstPage: (callback: () => void) => ipcRenderer.on('menu:first-page', callback),
  onMenuLastPage: (callback: () => void) => ipcRenderer.on('menu:last-page', callback),
  onMenuPrevPage: (callback: () => void) => ipcRenderer.on('menu:prev-page', callback),
  onMenuNextPage: (callback: () => void) => ipcRenderer.on('menu:next-page', callback),
  onMenuPreferences: (callback: () => void) => ipcRenderer.on('menu:preferences', callback),
  onMenuUpgradeLTV: (callback: () => void) => ipcRenderer.on('menu:upgrade-ltv', callback),
  onMenuAddTimestamp: (callback: () => void) => ipcRenderer.on('menu:add-timestamp', callback),

  onFileOpened: (callback: (event: any, data: { path: string; data: Uint8Array }) => void) =>
    ipcRenderer.on('file:opened', callback),
});
