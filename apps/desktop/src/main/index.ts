import { app, BrowserWindow, ipcMain, dialog, Menu, shell } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { windowManager } from './window-manager';

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string;
declare const MAIN_WINDOW_VITE_NAME: string;

let mainWindow: BrowserWindow | null = null;

function createWindow(opts?: { x?: number; y?: number }): BrowserWindow {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    title: 'AnyEditor',
    x: opts?.x,
    y: opts?.y,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 15, y: 15 },
  });

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    win.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
  }

  // The first window we open becomes the menu owner.
  if (!mainWindow) mainWindow = win;
  win.on('closed', () => { if (win === mainWindow) mainWindow = null; });

  if (!menuBuilt) {
    buildMenu();
    menuBuilt = true;
  }

  // ---- WebContentsView refactor (sub-phase 1) ----
  // Register the new frame with the window manager and spawn a
  // single placeholder tab inside it so we can verify the
  // WebContentsView architecture works end-to-end. The existing
  // BrowserWindow renderer (the App) still runs and is visible —
  // the placeholder tab overlays the bottom portion. We'll start
  // removing the existing renderer once sub-phase 2 wires real
  // file loading through the tab pipeline.
  windowManager.registerFrame(win);

  return win;
}

let menuBuilt = false;

function buildMenu(): void {
  // Send a menu event to the focused frame's renderer. Falls back to
  // any frame if nothing is focused. Critical: in multi-window mode
  // the "main" window is just the first one opened — menu actions
  // need to go to whichever window the user is actually using.
  const sendToFocusedFrame = (channel: string, ...args: any[]) => {
    const focused = BrowserWindow.getFocusedWindow();
    // Could be a WebContentsView-hosting frame or one of those tab views;
    // we want the frame (its main webContents). For WebContentsView tabs,
    // BrowserWindow.getFocusedWindow returns the owning BrowserWindow, so
    // its main webContents IS the frame.
    const target = focused ?? mainWindow ?? BrowserWindow.getAllWindows()[0];
    target?.webContents.send(channel, ...args);
  };

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Open...',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendToFocusedFrame('menu:open'),
        },
        {
          label: 'Save',
          accelerator: 'CmdOrCtrl+S',
          click: () => sendToFocusedFrame('menu:save'),
        },
        {
          label: 'Save As...',
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => sendToFocusedFrame('menu:save-as'),
        },
        {
          label: 'Export Encrypted...',
          click: () => sendToFocusedFrame('menu:export-encrypted'),
        },
        {
          label: 'Export as Flat PDF...',
          click: () => sendToFocusedFrame('menu:export-flat'),
        },
        { type: 'separator' },
        {
          label: 'Security',
          submenu: [
            {
              label: 'Upgrade to LTV (PAdES-B-LT)...',
              click: () => sendToFocusedFrame('menu:upgrade-ltv'),
            },
            {
              label: 'Add Document Timestamp...',
              click: () => sendToFocusedFrame('menu:add-timestamp'),
            },
          ],
        },
        { type: 'separator' },
        {
          label: 'Print...',
          accelerator: 'CmdOrCtrl+P',
          click: () => sendToFocusedFrame('menu:print'),
        },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        {
          label: 'Find...',
          accelerator: 'CmdOrCtrl+F',
          click: () => sendToFocusedFrame('menu:find'),
        },
        { type: 'separator' },
        {
          label: 'Preferences...',
          accelerator: 'CmdOrCtrl+,',
          click: () => sendToFocusedFrame('menu:preferences'),
        },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Zoom In',
          accelerator: 'CmdOrCtrl+=',
          click: () => sendToFocusedFrame('menu:zoom-in'),
        },
        {
          label: 'Zoom Out',
          accelerator: 'CmdOrCtrl+-',
          click: () => sendToFocusedFrame('menu:zoom-out'),
        },
        {
          label: 'Fit to Width',
          accelerator: 'CmdOrCtrl+1',
          click: () => sendToFocusedFrame('menu:fit-width'),
        },
        {
          label: 'Fit to Page',
          accelerator: 'CmdOrCtrl+2',
          click: () => sendToFocusedFrame('menu:fit-page'),
        },
        { type: 'separator' },
        {
          label: 'Toggle Sidebar',
          accelerator: 'CmdOrCtrl+B',
          click: () => sendToFocusedFrame('menu:toggle-sidebar'),
        },
        { type: 'separator' },
        { role: 'toggleDevTools' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Page',
      submenu: [
        {
          label: 'Rotate Clockwise',
          accelerator: 'CmdOrCtrl+R',
          click: () => sendToFocusedFrame('menu:rotate-cw'),
        },
        {
          label: 'Rotate Counter-Clockwise',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => sendToFocusedFrame('menu:rotate-ccw'),
        },
        { type: 'separator' },
        {
          label: 'First Page',
          accelerator: 'Home',
          click: () => sendToFocusedFrame('menu:first-page'),
        },
        {
          label: 'Last Page',
          accelerator: 'End',
          click: () => sendToFocusedFrame('menu:last-page'),
        },
        {
          label: 'Previous Page',
          accelerator: 'PageUp',
          click: () => sendToFocusedFrame('menu:prev-page'),
        },
        {
          label: 'Next Page',
          accelerator: 'PageDown',
          click: () => sendToFocusedFrame('menu:next-page'),
        },
      ],
    },
  ];

  if (process.platform === 'darwin') {
    template.unshift({
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    });
  }

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// IPC Handlers
ipcMain.handle('dialog:openFile', async () => {
  const imageExts = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'];
  const textExts = [
    'txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'log',
    'xml', 'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
    'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'sh', 'bash', 'zsh',
    'py', 'rb', 'go', 'rs', 'c', 'h', 'cpp', 'hpp', 'java', 'kt', 'swift',
    'sql', 'graphql', 'gql',
  ];
  const result = await dialog.showOpenDialog({
    filters: [
      { name: 'Supported Files', extensions: ['pdf', ...imageExts, ...textExts] },
      { name: 'PDF Files', extensions: ['pdf'] },
      { name: 'Images', extensions: imageExts },
      { name: 'Text Files', extensions: textExts },
    ],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const filePath = result.filePaths[0];
  const data = fs.readFileSync(filePath);
  return { path: filePath, data: new Uint8Array(data) };
});

ipcMain.handle('dialog:openAnyFile', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const filePath = result.filePaths[0];
  const data = fs.readFileSync(filePath);
  return { path: filePath, data: new Uint8Array(data) };
});

ipcMain.handle('dialog:saveFile', async (
  _event,
  defaultPath?: string,
  filters?: Array<{ name: string; extensions: string[] }>,
) => {
  const result = await dialog.showSaveDialog({
    defaultPath,
    filters: filters ?? [{ name: 'PDF Files', extensions: ['pdf'] }],
  });
  if (result.canceled || !result.filePath) return null;
  return result.filePath;
});

ipcMain.handle('file:save', async (_event, filePath: string, data: Uint8Array) => {
  fs.writeFileSync(filePath, Buffer.from(data));
  return true;
});

ipcMain.handle('file:read', async (_event, filePath: string) => {
  const data = fs.readFileSync(filePath);
  return new Uint8Array(data);
});

ipcMain.handle('app:print', async (_event, data?: Uint8Array) => {
  console.log('[print] handler called, bytes:', data?.length);
  // No bytes: print whatever's in the focused window (used by text /
  // image views that don't ship serialized bytes).
  if (!data || data.length === 0) {
    BrowserWindow.getFocusedWindow()?.webContents.print({ silent: false });
    return { ok: true };
  }

  // PDF print path: spawn a hidden BrowserWindow that loads our
  // dedicated print.html. The print renderer uses pdfjs to draw each
  // PDF page to its own <canvas> at exact CSS pixel dimensions, then
  // signals ready. We then call webContents.print({ silent: false })
  // on that window — Electron surfaces the OS native print dialog
  // (NSPrintPanel on macOS, PrintDlg on Windows, GtkPrintOperation
  // on Linux) targeting our pages. No Preview, no AppleScript, no
  // DOM-clipping issues. Same UX across platforms.
  // The print window MUST be visible — macOS attaches the print
  // sheet as a modal on the window, so a hidden window has nowhere
  // to display the dialog. We make it small + minimal-chrome so it
  // doesn't visually intrude behind the print dialog.
  const focused = BrowserWindow.getFocusedWindow();
  const focBounds = focused?.getBounds();
  const printWin = new BrowserWindow({
    width: 600,
    height: 80,
    // Centre under the focused frame so the sheet appears anchored
    // to the user's current document.
    x: focBounds ? focBounds.x + Math.floor((focBounds.width - 600) / 2) : undefined,
    y: focBounds ? focBounds.y + 80 : undefined,
    title: 'Print',
    show: true,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    webPreferences: {
      preload: path.join(__dirname, 'tab-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const printUrl = MAIN_WINDOW_VITE_DEV_SERVER_URL
    ? `${MAIN_WINDOW_VITE_DEV_SERVER_URL}/print.html`
    : `file://${path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/print.html`)}`;

  // Race the renderer-ready signal with a load-failure timeout so a
  // broken print renderer can't hang the IPC forever.
  const rendererReady = new Promise<void>((resolve) => {
    const onReady = () => { ipcMain.removeListener('print:renderer-ready', onReady); resolve(); };
    ipcMain.on('print:renderer-ready', onReady);
  });
  const renderingDone = new Promise<void>((resolve) => {
    const onDone = () => { ipcMain.removeListener('print:ready', onDone); resolve(); };
    ipcMain.on('print:ready', onDone);
  });

  console.log('[print] loading:', printUrl);
  await printWin.loadURL(printUrl);
  console.log('[print] loaded; waiting for renderer ready');
  await rendererReady;
  console.log('[print] renderer ready; sending bytes');
  printWin.webContents.send('print:load', data);
  await renderingDone;
  console.log('[print] rendering done; invoking webContents.print');

  // Bring the print window forward + ensure it's stable before invoking
  // print. macOS will refuse to show the print sheet if it can't anchor
  // to a properly-realised window.
  printWin.show();
  printWin.focus();
  await new Promise((r) => setTimeout(r, 200));

  return new Promise<{ ok: true }>((resolve) => {
    printWin.webContents.print(
      { silent: false, printBackground: false },
      async (success, failureReason) => {
        console.log('[print] dialog dismissed; success:', success, 'reason:', failureReason);

        // If no default printer is configured, Electron's print
        // dialog won't show at all (NSPrintPanel on macOS bails out
        // when zero printers are enumerated). Surface this clearly:
        // ask the user whether they want to save as a flattened PDF
        // instead, rather than silently swapping in a save dialog.
        if (!success && failureReason && /no printer/i.test(failureReason)) {
          const choice = await dialog.showMessageBox(focused ?? printWin, {
            type: 'info',
            buttons: ['Save as PDF…', 'Cancel'],
            defaultId: 0,
            cancelId: 1,
            title: 'No printer detected',
            message: 'No printer detected',
            detail:
              'No printer is configured on this system, so the print dialog cannot be shown. ' +
              'Would you like to save the document as a flattened PDF instead?',
          });
          if (choice.response === 0) {
            try {
              const pdfBytes = await printWin.webContents.printToPDF({
                printBackground: false,
                pageSize: 'Letter',
                margins: { marginType: 'none' },
              });
              const target = await dialog.showSaveDialog(focused ?? printWin, {
                title: 'Save as PDF',
                defaultPath: 'document.pdf',
                filters: [{ name: 'PDF', extensions: ['pdf'] }],
              });
              if (!target.canceled && target.filePath) {
                fs.writeFileSync(target.filePath, pdfBytes);
              }
            } catch (e) {
              console.warn('[print] printToPDF fallback failed:', e);
            }
          }
        }

        setTimeout(() => { if (!printWin.isDestroyed()) printWin.close(); }, 500);
        resolve({ ok: true });
      },
    );
  });
});

/**
 * Walk the PDF bytes and find every /ByteRange [a b c d] declaration.
 * Returns the byte range and the offset where /Contents <...> begins.
 */
function extractSignatures(pdf: Uint8Array): Array<{
  fieldName: string;
  byteRange: number[];
  signatureBytes: Uint8Array;
  subFilter: string;
  certBytes: Uint8Array | null;
}> {
  const text = Buffer.from(pdf).toString('latin1');
  const out: Array<{
    fieldName: string;
    byteRange: number[];
    signatureBytes: Uint8Array;
    subFilter: string;
    certBytes: Uint8Array | null;
  }> = [];
  // Find every signature dict: /Type /Sig with /ByteRange + /Contents.
  // Capture /SubFilter (defaults to adbe.pkcs7.detached for legacy files
  // that omit it) and /Cert (legacy adbe.x509.rsa_sha1 carries its cert
  // here rather than inside a PKCS#7 envelope).
  const sigRegex = /<<([^<>]*?\/Type\s*\/Sig[\s\S]*?)\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\][\s\S]*?\/Contents\s*<([0-9a-fA-F\s]+)>/g;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = sigRegex.exec(text))) {
    const dictHead = m[1];
    const byteRange = [parseInt(m[2]), parseInt(m[3]), parseInt(m[4]), parseInt(m[5])];
    const hex = m[6].replace(/\s+/g, '');
    const bytes = Buffer.from(hex, 'hex');
    const sf = /\/SubFilter\s*\/([\w.]+)/.exec(dictHead)?.[1] ?? 'adbe.pkcs7.detached';
    // /Cert can be a hex string OR an array of hex strings (cert chain).
    let certBytes: Uint8Array | null = null;
    const certHex = /\/Cert\s*<([0-9a-fA-F\s]+)>/.exec(dictHead);
    if (certHex) {
      certBytes = new Uint8Array(Buffer.from(certHex[1].replace(/\s+/g, ''), 'hex'));
    } else {
      const certArr = /\/Cert\s*\[\s*<([0-9a-fA-F\s]+)>/.exec(dictHead);
      if (certArr) certBytes = new Uint8Array(Buffer.from(certArr[1].replace(/\s+/g, ''), 'hex'));
    }
    out.push({
      fieldName: `Signature${++i}`,
      byteRange,
      signatureBytes: new Uint8Array(bytes),
      subFilter: sf,
      certBytes,
    });
  }
  return out;
}

/**
 * Move an out-of-process tab (WebContentsView) to another window.
 * If the cursor is over an existing AnyEditor frame, the view is
 * reparented to that frame (the renderer stays alive — DOM and JS
 * heap are preserved). Otherwise a fresh frame is spawned at the
 * drop location and the view attaches there.
 */
ipcMain.handle('frame:detach-tab-to-window', async (
  event,
  params: { tabId: string; screenX: number; screenY: number },
): Promise<{ ok: true; target: 'existing' | 'new'; frameId: number } | { error: string }> => {
  const tab = windowManager.getTab(params.tabId);
  if (!tab) return { error: 'tab not found' };
  const sourceFrameId = BrowserWindow.fromWebContents(event.sender)?.id;
  const x = params.screenX;
  const y = params.screenY;

  // Try to find an existing AnyEditor window the cursor is over.
  let target: BrowserWindow | null = null;
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue;
    if (w.id === sourceFrameId) continue;
    const b = w.getBounds();
    if (x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height) {
      target = w;
      break;
    }
  }
  const wasExisting = !!target;

  // No matching window — spawn a new one. Position the title bar a
  // little up + left of the cursor (Chrome tear-off feel).
  if (!target) {
    target = createWindow({
      x: Math.max(0, x - 80),
      y: Math.max(0, y - 20),
    });
    // Wait for the new frame's renderer to finish loading before
    // reparenting the view + notifying it about the arriving tab.
    await new Promise<void>((resolve) => {
      target!.webContents.once('did-finish-load', () => resolve());
    });
  }

  // Tell the source frame to drop the tab from its strip.
  if (sourceFrameId) {
    const oldFrame = BrowserWindow.fromId(sourceFrameId);
    oldFrame?.webContents.send('frame:tab-removed', { id: params.tabId });
  }

  // Reparent the WebContentsView. Renderer process keeps running.
  windowManager.moveTabToFrame(params.tabId, target.id);

  // Tell the target frame to add the tab to its strip.
  target.webContents.send('frame:tab-arrived', {
    id: params.tabId,
    fileName: tab.fileName,
    fileType: tab.fileType,
    path: tab.path,
  });
  target.focus();

  return { ok: true, target: wasExisting ? 'existing' : 'new', frameId: target.id };
});

ipcMain.handle('app:decryptPdf', async (
  _event,
  pdfBytes: Uint8Array,
  password: string,
  ownerPassword?: string,
): Promise<{ plaintext: Uint8Array; cipherMode: string } | { error: string }> => {
  try {
    // Import the decryption module directly to avoid pulling in the
    // rest of @anyeditor/core (which has browser-only modules like
    // canvas rendering that reference `document` at top level).
    const mod = await import('@anyeditor/core/decrypt');
    const res = mod.decryptPdfNative(pdfBytes, { password, ownerPassword });
    return { plaintext: res.plaintext, cipherMode: res.cipherMode };
  } catch (e: any) {
    return { error: e.message ?? 'decrypt failed' };
  }
});

ipcMain.handle('app:verifySignatures', async (_event, pdfBytes: Uint8Array): Promise<any> => {
  const forge = await import('node-forge');
  const crypto = await import('crypto');
  const sigs = extractSignatures(pdfBytes);
  const out: any[] = [];

  for (const s of sigs) {
    const [s1, l1, s2, l2] = s.byteRange;
    const fileLen = pdfBytes.length;
    // Spec: digest covers everything except the hex value of /Contents.
    // s1 must start at 0; s2+l2 must equal the file length (no trailing
    // bytes outside the digest — even one would let an attacker append).
    const coversWholeDocument = s1 === 0 && s2 + l2 === fileLen;
    const covered = Buffer.concat([
      Buffer.from(pdfBytes.subarray(s1, s1 + l1)),
      Buffer.from(pdfBytes.subarray(s2, s2 + l2)),
    ]);

    let result: any = {
      fieldName: s.fieldName,
      subFilter: s.subFilter,
      digestValid: false,
      signatureValid: false,
      certSubject: null,
      certIssuer: null,
      certValidFrom: null,
      certValidTo: null,
      certCurrentlyValid: null,
      certTrusted: null,
      signedAt: null,
      reason: null,
      location: null,
      coversWholeDocument,
      hashAlgorithm: null,
      legacyAlgorithm: false,
    };

    // Mark known-weak algorithms so consumers can warn.
    if (s.subFilter === 'adbe.x509.rsa_sha1' || s.subFilter === 'adbe.pkcs7.sha1') {
      result.legacyAlgorithm = true;
    }

    // Branch on SubFilter. The legacy `adbe.x509.rsa_sha1` format isn't
    // a PKCS#7 envelope — /Contents is a raw RSA-SHA1 signature and the
    // signing cert lives separately in /Cert. Handle it before falling
    // through to the PKCS#7 path.
    if (s.subFilter === 'adbe.x509.rsa_sha1') {
      try {
        if (!s.certBytes) throw new Error('adbe.x509.rsa_sha1 requires /Cert');
        const certDer = Buffer.from(s.certBytes);
        const certAsn1 = forge.asn1.fromDer(forge.util.createBuffer(certDer.toString('binary')));
        const cert = forge.pki.certificateFromAsn1(certAsn1) as any;
        const subjAttrs = cert.subject?.attributes ?? [];
        const issuerAttrs = cert.issuer?.attributes ?? [];
        result.certSubject = subjAttrs.map((a: any) => `${a.shortName ?? a.name ?? a.type}=${a.value}`).join(', ');
        result.certIssuer = issuerAttrs.map((a: any) => `${a.shortName ?? a.name ?? a.type}=${a.value}`).join(', ');
        result.certValidFrom = cert.validity?.notBefore?.toISOString?.() ?? null;
        result.certValidTo = cert.validity?.notAfter?.toISOString?.() ?? null;
        const now = new Date();
        result.certCurrentlyValid = cert.validity ?
          now >= cert.validity.notBefore && now <= cert.validity.notAfter : null;
        result.hashAlgorithm = 'sha1';
        // Verify raw RSA-SHA1 signature.
        const expected = crypto.createHash('sha1').update(covered).digest();
        const certPem = forge.pki.certificateToPem(cert);
        const x509 = new (crypto.X509Certificate as any)(certPem);
        const ok = crypto.createVerify('SHA1').update(covered).end()
          .verify(x509.publicKey, Buffer.from(s.signatureBytes));
        result.digestValid = ok; // raw sig already covers digest
        void expected;
        result.signatureValid = ok && result.certCurrentlyValid !== false;
      } catch (e: any) {
        result.error = `adbe.x509.rsa_sha1 verify failed: ${e.message}`;
      }
      out.push(result);
      continue;
    }

    try {
      // Parse the PKCS#7 SignedData
      const buf = forge.util.createBuffer();
      for (const b of s.signatureBytes) buf.putByte(b);
      const asn1 = forge.asn1.fromDer(buf);
      const p7 = forge.pkcs7.messageFromAsn1(asn1) as any;

      // Surface signer cert info
      const cert: any = p7.certificates?.[0];
      if (cert) {
        const subjAttrs = cert.subject?.attributes ?? [];
        const issuerAttrs = cert.issuer?.attributes ?? [];
        result.certSubject = subjAttrs.map((a: any) => `${a.shortName ?? a.name ?? a.type}=${a.value}`).join(', ');
        result.certIssuer = issuerAttrs.map((a: any) => `${a.shortName ?? a.name ?? a.type}=${a.value}`).join(', ');
        result.certValidFrom = cert.validity?.notBefore?.toISOString?.() ?? null;
        result.certValidTo = cert.validity?.notAfter?.toISOString?.() ?? null;
        const now = new Date();
        result.certCurrentlyValid = cert.validity ?
          now >= cert.validity.notBefore && now <= cert.validity.notAfter : null;

        // Cert chain trust check against OS roots, using Node's built-in
        // X509Certificate. We try to verify the chain provided in the PKCS#7
        // bundle; if any cert verifies against a root we recognise, mark trusted.
        try {
          const certPem = forge.pki.certificateToPem(cert);
          const x509 = new (crypto.X509Certificate as any)(certPem);
          // Build candidate chain from p7.certificates
          const chainPems = (p7.certificates ?? []).map((c: any) => forge.pki.certificateToPem(c));
          const rootCerts = (crypto as any).getCACertificates?.() ?? [];
          let trusted = false;
          for (const issuerPem of [...chainPems, ...rootCerts]) {
            try {
              const issuer = new (crypto.X509Certificate as any)(issuerPem);
              if (x509.checkIssued(issuer) && x509.verify(issuer.publicKey)) {
                trusted = true;
                break;
              }
            } catch {}
          }
          result.certTrusted = trusted;

          // Best-effort revocation: try OCSP first, fall back to CRL.
          const issuerPem = chainPems[1] ?? null;
          let revocationStatus: 'good' | 'revoked' | 'unknown' | null = null;
          if (issuerPem) {
            revocationStatus = await checkOcsp(certPem, issuerPem);
          }
          if (revocationStatus === null) {
            revocationStatus = await checkCrl(certPem);
          }
          result.revocationStatus = revocationStatus;
        } catch {
          result.certTrusted = null;
          result.revocationStatus = null;
        }
      }

      // Find the signerInfo and walk its signedAttrs for the messageDigest.
      // node-forge stores parsed signerInfos at p7.rawCapture.signerInfos but the
      // signedAttrs ASN.1 is at p7.rawCapture.authenticatedAttributes.
      const rc = p7.rawCapture ?? {};
      const digestAlgOid = rc.digestAlgorithm?.value?.[0]?.value
        ? forge.asn1.derToOid(rc.digestAlgorithm.value[0].value as string)
        : null;
      const hashAlg = digestAlgOid ? oidToHashName(digestAlgOid) : 'sha256';
      result.hashAlgorithm = hashAlg;

      // If signedAttrs are present, the signed value is the DER of those attrs
      // and one of those attrs (1.2.840.113549.1.9.4) carries the messageDigest
      // (which equals digest(covered)). Otherwise the digest is over `covered` directly.
      const signedAttrs = rc.authenticatedAttributes ?? rc.authenticatedAttributesAsn1
        ?? rc.signedAttrs;

      const expected = crypto.createHash(hashAlg).update(covered).digest();

      if (Array.isArray(signedAttrs) && signedAttrs.length) {
        // Find messageDigest attribute (OID 1.2.840.113549.1.9.4)
        const mdOid = '1.2.840.113549.1.9.4';
        let claimedDigest: Buffer | null = null;
        for (const attr of signedAttrs) {
          // Each attr is a SEQUENCE { OID, SET }
          const oidBytes = attr.value?.[0]?.value;
          if (typeof oidBytes !== 'string') continue;
          if (forge.asn1.derToOid(oidBytes) !== mdOid) continue;
          // The SET contains exactly one OCTET STRING (Type 4) with the digest.
          // Reject non-OCTET-STRING types so we don't accept a forged dummy.
          const setVal = attr.value?.[1]?.value?.[0];
          if (setVal?.type !== forge.asn1.Type.OCTETSTRING) continue;
          const oct = setVal?.value;
          if (typeof oct === 'string') {
            claimedDigest = Buffer.from(oct, 'binary');
            break;
          }
        }
        result.digestValid = claimedDigest ? claimedDigest.equals(expected) : false;
      } else {
        // No signed attributes — extremely rare. Per RFC 5652, when
        // signedAttrs is absent the signature is over the eContent directly.
        // For detached PKCS#7 we don't have eContent in the bundle (it lives
        // in the byte-range), and verifying without forge's full SignerInfo
        // pipeline is not safe — be conservative and report digestValid=false.
        result.digestValid = false;
      }

      // Best-effort signed time
      const signingTimeOid = '1.2.840.113549.1.9.5';
      if (Array.isArray(signedAttrs)) {
        for (const attr of signedAttrs) {
          const oidBytes = attr.value?.[0]?.value;
          if (typeof oidBytes !== 'string' || forge.asn1.derToOid(oidBytes) !== signingTimeOid) continue;
          const utc = attr.value?.[1]?.value?.[0]?.value;
          if (utc) result.signedAt = String(utc);
        }
      }

      // Mark signatureValid as: digest matches AND cert currently valid
      result.signatureValid = !!result.digestValid && result.certCurrentlyValid !== false;
    } catch (e: any) {
      result.error = e.message;
    }
    out.push(result);
  }
  return { signatures: out };
});

function oidToHashName(oid: string): string {
  const m: Record<string, string> = {
    '1.3.14.3.2.26': 'sha1',
    '2.16.840.1.101.3.4.2.1': 'sha256',
    '2.16.840.1.101.3.4.2.2': 'sha384',
    '2.16.840.1.101.3.4.2.3': 'sha512',
    '2.16.840.1.101.3.4.2.4': 'sha224',
  };
  return m[oid] ?? 'sha256';
}

/**
 * Best-effort CRL revocation check. Reads the leaf cert's CRL Distribution
 * Points extension (id-ce-cRLDistributionPoints, OID 2.5.29.31), fetches the
 * first available HTTP CRL, parses it, and checks whether the leaf serial is
 * in the revoked list.
 */
async function checkCrl(leafPem: string): Promise<'good' | 'revoked' | 'unknown' | null> {
  try {
    const forge = await import('node-forge');
    const leaf = forge.pki.certificateFromPem(leafPem);
    const cdp: any = leaf.extensions?.find((e: any) => e.id === '2.5.29.31');
    if (!cdp) return null;
    // node-forge parses CRL distribution points into ext.altNames-like structures.
    // Look for any GeneralName URI that starts with http(s).
    let crlUrl: string | null = null;
    const visit = (node: any) => {
      if (!node) return;
      if (typeof node === 'string' && /^https?:\/\//.test(node)) crlUrl ??= node;
      else if (Array.isArray(node)) node.forEach(visit);
      else if (typeof node === 'object') Object.values(node).forEach(visit);
    };
    visit(cdp);
    if (!crlUrl) return null;

    const fetchFn: any = (globalThis as any).fetch;
    if (!fetchFn) return null;
    const resp = await fetchFn(crlUrl);
    if (!resp.ok) return null;
    const buf = Buffer.from(await resp.arrayBuffer());

    // Walk the CertificateList per RFC 5280 §5.1 with positional accuracy
    // rather than a "find any SEQUENCE OF (SEQUENCE { INTEGER, ... })"
    // heuristic. The previous heuristic matched generalNames or other
    // sequences that happen to start with INTEGERs and produced false
    // positives/negatives.
    try {
      const A = forge.asn1;
      const asn1 = A.fromDer(forge.util.createBuffer(buf.toString('binary')));
      // CertificateList ::= SEQUENCE { tbsCertList, sigAlg, sig }
      const tbs = (asn1 as any).value?.[0];
      if (!tbs || !Array.isArray(tbs.value)) return null;
      // TBSCertList ::= SEQUENCE {
      //   version            Version OPTIONAL  -- INTEGER, only present if v2
      //   signature          AlgorithmIdentifier  -- SEQUENCE
      //   issuer             Name  -- SEQUENCE
      //   thisUpdate         Time  -- UTCTime or GeneralizedTime
      //   nextUpdate         Time OPTIONAL
      //   revokedCertificates SEQUENCE OF SEQUENCE { ... } OPTIONAL
      //   crlExtensions  [0]  EXPLICIT Extensions OPTIONAL  -- context-tagged
      // }
      const tbsChildren: any[] = tbs.value;
      let cursor = 0;
      // Optional version: INTEGER
      if (tbsChildren[cursor]?.type === A.Type.INTEGER &&
          tbsChildren[cursor]?.tagClass === A.Class.UNIVERSAL) {
        cursor++; // version
      }
      cursor++; // signature (SEQUENCE)
      cursor++; // issuer (SEQUENCE)
      // thisUpdate: UTCTime (Type=23) or GeneralizedTime (Type=24)
      cursor++;
      // nextUpdate: optional Time
      if (cursor < tbsChildren.length &&
          (tbsChildren[cursor]?.type === A.Type.UTCTIME ||
           tbsChildren[cursor]?.type === A.Type.GENERALIZEDTIME)) {
        cursor++;
      }
      // revokedCertificates: optional SEQUENCE — universal SEQUENCE
      // (crlExtensions is [0] EXPLICIT, context-tagged — distinguish by tagClass)
      let revokedListSeq: any = null;
      if (cursor < tbsChildren.length &&
          tbsChildren[cursor]?.tagClass === A.Class.UNIVERSAL &&
          tbsChildren[cursor]?.type === A.Type.SEQUENCE) {
        revokedListSeq = tbsChildren[cursor];
      }
      if (!revokedListSeq) return 'good'; // no revoked certs in this CRL
      const targetSerial = leaf.serialNumber.toLowerCase().replace(/^0+/, '');
      // Each entry: SEQUENCE { userCertificate INTEGER, revocationDate Time, crlEntryExtensions? }
      for (const entry of revokedListSeq.value) {
        if (entry?.type !== A.Type.SEQUENCE) continue;
        const serialNode = entry.value?.[0];
        if (serialNode?.type !== A.Type.INTEGER) continue;
        const serialBytes = serialNode.value;
        if (typeof serialBytes !== 'string') continue;
        const hex = forge.util.bytesToHex(serialBytes).toLowerCase().replace(/^0+/, '');
        if (hex === targetSerial) return 'revoked';
      }
      return 'good';
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}

/**
 * Best-effort OCSP revocation check. Given a leaf cert and its issuer (PEM),
 * extract the OCSP responder URL from the leaf's AIA extension, build an OCSP
 * request, POST it, and parse the response status. Returns null on any failure
 * so verification can degrade gracefully.
 */
async function checkOcsp(leafPem: string, issuerPem: string): Promise<'good' | 'revoked' | 'unknown' | null> {
  try {
    const forge = await import('node-forge');
    const leaf = forge.pki.certificateFromPem(leafPem);
    const issuer = forge.pki.certificateFromPem(issuerPem);
    // Find AIA OCSP URL (extension OID 1.3.6.1.5.5.7.1.1, accessMethod id-ad-ocsp 1.3.6.1.5.5.7.48.1)
    const ext: any = leaf.extensions?.find((e: any) => e.id === '1.3.6.1.5.5.7.1.1');
    if (!ext) return null;
    // node-forge parses AIA into ext.accessDescriptions
    const ocspUrl = ext.accessDescriptions?.find((ad: any) => ad.accessMethod === '1.3.6.1.5.5.7.48.1')?.accessLocation?.value;
    if (!ocspUrl || typeof ocspUrl !== 'string') return null;

    // Build a minimal OCSP request: just the certID. We don't sign the request.
    // Per RFC 6960 §4.1.1, the certID hashes are computed over the SUBJECT NAME
    // and SUBJECT PUBLIC KEY fields of the issuer cert as they appear in the
    // DER, not over re-encoded versions. To get that, we re-parse the issuer
    // cert's tbsCertificate and pull the subject Name and SubjectPublicKeyInfo
    // from their original positions.
    const A = forge.asn1;
    const issuerDerStr = forge.pki.pemToDer(issuerPem).getBytes();
    const issuerCertAsn1 = A.fromDer(issuerDerStr) as any;
    // Certificate ::= SEQUENCE { tbsCertificate, signatureAlgorithm, signatureValue }
    const issuerTbs = issuerCertAsn1.value[0];
    // tbsCertificate ::= SEQUENCE {
    //   [0] EXPLICIT version DEFAULT v1,    -- present iff tagClass=context,type=0
    //   serialNumber INTEGER,
    //   signature AlgorithmIdentifier (SEQUENCE),
    //   issuer Name (SEQUENCE),
    //   validity (SEQUENCE),
    //   subject Name (SEQUENCE),
    //   subjectPublicKeyInfo (SEQUENCE),
    //   ...
    // }
    const tbsChildren: any[] = issuerTbs.value;
    const hasVersion =
      tbsChildren[0]?.tagClass === A.Class.CONTEXT_SPECIFIC && tbsChildren[0]?.type === 0;
    const subjectIdx = hasVersion ? 5 : 4;
    const spkiIdx = hasVersion ? 6 : 5;
    const subjectNameAsn1 = tbsChildren[subjectIdx];
    const spkiAsn1 = tbsChildren[spkiIdx];
    // SubjectPublicKeyInfo ::= SEQUENCE { algorithm AlgorithmIdentifier, subjectPublicKey BIT STRING }
    // Per RFC 6960 §4.1.1: "issuerKeyHash is the hash of the issuer's public
    // key. The hash shall be calculated over the value (excluding tag and
    // length) of the subject public key field in the issuer's certificate."
    // The "subject public key field" is the BIT STRING; its DER value bytes
    // are: <unused-bits-byte><actual-bits>. RFC 6960 says hash *value* of the
    // BIT STRING — that means the bit string contents WITHOUT the unused-bits
    // count byte (the universally-deployed Adobe/OpenSSL convention).
    const subjectPublicKeyBitString = spkiAsn1.value[1];
    // forge represents BIT STRING value bytes including the leading unused-bits byte.
    let bitStringBytes: string = subjectPublicKeyBitString.value;
    if (typeof bitStringBytes === 'string' && bitStringBytes.length > 0) {
      bitStringBytes = bitStringBytes.slice(1); // strip unused-bits indicator
    }

    const sha1 = forge.md.sha1.create();
    sha1.update(A.toDer(subjectNameAsn1).getBytes());
    const issuerNameHash = sha1.digest().getBytes();

    const sha1k = forge.md.sha1.create();
    sha1k.update(bitStringBytes);
    const issuerKeyHash = sha1k.digest().getBytes();

    const serialBytes = forge.util.hexToBytes(leaf.serialNumber);

    const certID = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
      // hashAlgorithm = sha1
      A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
        A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer('1.3.14.3.2.26').getBytes()),
        A.create(A.Class.UNIVERSAL, A.Type.NULL, false, ''),
      ]),
      A.create(A.Class.UNIVERSAL, A.Type.OCTETSTRING, false, issuerNameHash),
      A.create(A.Class.UNIVERSAL, A.Type.OCTETSTRING, false, issuerKeyHash),
      A.create(A.Class.UNIVERSAL, A.Type.INTEGER, false, serialBytes),
    ]);
    const request = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
      A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [certID]),
    ]);
    const tbsRequest = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
      A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [request]),
    ]);
    const ocspReq = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [tbsRequest]);
    const reqDer = A.toDer(ocspReq).getBytes();
    const reqBuf = Buffer.from(reqDer, 'binary');

    // POST to the responder
    const fetchFn: any = (globalThis as any).fetch;
    if (!fetchFn) return null;
    const resp = await fetchFn(ocspUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/ocsp-request' },
      body: reqBuf,
    });
    if (!resp.ok) return null;
    const respBuf = Buffer.from(await resp.arrayBuffer());

    // Parse the OCSP response: OCSPResponse ::= SEQUENCE { responseStatus, responseBytes? }
    const respAsn1 = A.fromDer(forge.util.createBuffer(respBuf.toString('binary')));
    const status = (respAsn1 as any).value?.[0]?.value;
    const statusByte = typeof status === 'string' ? status.charCodeAt(0) : 0;
    if (statusByte !== 0) return 'unknown'; // 0 = successful
    // Successful: responseBytes -> OCTET STRING containing BasicOCSPResponse
    // Walk: responseBytes [0] EXPLICIT { responseType OID, response OCTET STRING }
    const responseBytes = (respAsn1 as any).value?.[1]?.value?.[0];
    const respOct = responseBytes?.value?.[1]?.value;
    if (typeof respOct !== 'string') return 'unknown';
    const basic = A.fromDer(forge.util.createBuffer(respOct));
    // BasicOCSPResponse ::= SEQUENCE { tbsResponseData, signatureAlgorithm, signature, certs?[0] }
    const tbsResponseData = (basic as any).value?.[0];
    // tbsResponseData includes responses: SEQUENCE OF SingleResponse
    // SingleResponse ::= SEQUENCE { certID, certStatus, thisUpdate, ... }
    // certStatus: CHOICE { good[0] NULL, revoked[1] {...}, unknown[2] NULL }
    const responses = (tbsResponseData as any).value?.find((v: any) => v.type === A.Type.SEQUENCE && Array.isArray(v.value) && v.value.every((c: any) => c.type === A.Type.SEQUENCE));
    const single = responses?.value?.[0];
    const certStatus = (single as any)?.value?.[1];
    if (!certStatus) return 'unknown';
    if (certStatus.tagClass === A.Class.CONTEXT_SPECIFIC) {
      if (certStatus.type === 0) return 'good';
      if (certStatus.type === 1) return 'revoked';
      if (certStatus.type === 2) return 'unknown';
    }
    return 'unknown';
  } catch {
    return null;
  }
}

function normalizeAlg(oid: string): string {
  // Map common OIDs / strings to Node hash names
  const m: Record<string, string> = {
    '1.3.14.3.2.26': 'sha1',
    '2.16.840.1.101.3.4.2.1': 'sha256',
    '2.16.840.1.101.3.4.2.2': 'sha384',
    '2.16.840.1.101.3.4.2.3': 'sha512',
    sha1: 'sha1', sha256: 'sha256', sha384: 'sha384', sha512: 'sha512',
  };
  return m[oid] ?? 'sha256';
}

/**
 * Take a flattened PDF (output of app:flattenViewToPdf) and embed
 * file attachments at the row-attachment paperclip positions. Each
 * attachment becomes a /FileAttachment annotation on page 0 at the
 * supplied rect, plus an entry in the /Names /EmbeddedFiles tree so
 * any reader's Attachments panel can list them. The result is a
 * static PDF where clicking a paperclip opens the bound file.
 */
ipcMain.handle('app:embedAttachmentsInPdf', async (
  _event,
  pdfBytes: Uint8Array,
  attachments: Array<{
    filename: string;
    bytes: Uint8Array;
    rect: { x: number; y: number; width: number; height: number };
  }>,
): Promise<{ ok: boolean; pdfBytes?: Uint8Array; error?: string }> => {
  try {
    const { PDFDocument, PDFName, PDFArray, PDFString, PDFHexString, PDFNumber } = await import('pdf-lib');
    const pdfDoc = await PDFDocument.load(pdfBytes);
    const page = pdfDoc.getPage(0);
    const ctx = pdfDoc.context;
    for (const att of attachments) {
      // 1. Embedded-file stream (PDF 1.7 §7.11.4 EmbeddedFile dictionary).
      const ef = ctx.flateStream(att.bytes, {
        Type: 'EmbeddedFile',
        Subtype: 'application/pdf',
        Params: {
          Size: att.bytes.byteLength,
          ModDate: PDFString.of(toPdfDate(new Date())),
        },
      });
      const efRef = ctx.register(ef);
      // 2. FileSpec dict (§7.11.3) — wraps the EF and gives the filename.
      const fs = ctx.obj({
        Type: 'Filespec',
        F: PDFString.of(att.filename),
        UF: PDFHexString.fromText(att.filename),
        EF: { F: efRef, UF: efRef },
        Desc: PDFString.of(att.filename),
      });
      const fsRef = ctx.register(fs);
      // 3. FileAttachment annotation (§12.5.6.15) at the icon rect.
      const x1 = att.rect.x;
      const y1 = att.rect.y;
      const x2 = att.rect.x + att.rect.width;
      const y2 = att.rect.y + att.rect.height;
      const annot = ctx.obj({
        Type: 'Annot',
        Subtype: 'FileAttachment',
        FS: fsRef,
        Rect: [PDFNumber.of(x1), PDFNumber.of(y1), PDFNumber.of(x2), PDFNumber.of(y2)],
        Name: 'Paperclip',
        Contents: PDFString.of(`Open ${att.filename}`),
        T: PDFString.of(att.filename),
        F: 4, // print + no-zoom flag bits
      });
      const annotRef = ctx.register(annot);
      // 4. Append to the page's /Annots.
      let annots = page.node.lookup(PDFName.of('Annots')) as InstanceType<typeof PDFArray> | undefined;
      if (!annots) {
        annots = ctx.obj([]) as InstanceType<typeof PDFArray>;
        page.node.set(PDFName.of('Annots'), annots);
      }
      annots.push(annotRef);
      // 5. Also add to /Names /EmbeddedFiles so the Attachments panel
      //    in any reader lists the file (PDF 1.7 §7.7.4).
      let names = pdfDoc.catalog.lookup(PDFName.of('Names')) as any;
      if (!names) {
        names = ctx.obj({});
        pdfDoc.catalog.set(PDFName.of('Names'), names);
      }
      let ef2 = names.lookup?.(PDFName.of('EmbeddedFiles')) as any;
      if (!ef2) {
        ef2 = ctx.obj({ Names: ctx.obj([]) });
        names.set(PDFName.of('EmbeddedFiles'), ef2);
      }
      const namesArr = ef2.lookup?.(PDFName.of('Names')) as InstanceType<typeof PDFArray> | undefined;
      if (namesArr) {
        namesArr.push(PDFString.of(att.filename));
        namesArr.push(fsRef);
      }
    }
    const out = await pdfDoc.save();
    return { ok: true, pdfBytes: new Uint8Array(out) };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  }
});

function toPdfDate(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `D:${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

/**
 * Capture a rectangular region of the current renderer as a PNG. Used
 * to refresh sidebar thumbnails for dynamic-XFA pages where pdfjs
 * rendering would just show the "Please open in Acrobat" stub — we
 * snapshot the page-wrapper DOM (white canvas + form overlay) instead.
 */
ipcMain.handle('app:capturePageRegion', async (
  event,
  rect: { x: number; y: number; width: number; height: number },
): Promise<{ ok: boolean; pngBase64?: string; error?: string }> => {
  try {
    const wc = event.sender;
    const r = {
      x: Math.max(0, Math.round(rect.x)),
      y: Math.max(0, Math.round(rect.y)),
      width: Math.max(1, Math.round(rect.width)),
      height: Math.max(1, Math.round(rect.height)),
    };
    const img = await wc.capturePage(r);
    return { ok: true, pngBase64: img.toPNG().toString('base64') };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  }
});

/**
 * Flatten the current viewer state into a static PDF using Electron's
 * webContents.printToPDF. The original PDF has only a "Please open in
 * Acrobat" stub for dynamic XFA forms, so emailing it leaves the
 * recipient seeing the stub. Capturing the rendered view bakes the
 * form data into a portable PDF that any reader can show.
 */
ipcMain.handle('app:flattenViewToPdf', async (event): Promise<{ ok: boolean; pdfBytes?: Uint8Array; error?: string }> => {
  try {
    const wc = event.sender;
    // Toggle a body class so the renderer can hide chrome (toolbar,
    // sidebar, status bar) during the capture.
    await wc.executeJavaScript('document.documentElement.classList.add("printing-pdf"); document.body.classList.add("printing-pdf");');
    try {
      // The viewer treats 1 PDF pt as 1 CSS px (so an A4 page is a
      // 595×842 px wrapper). Chromium's print pipeline assumes the
      // standard 96 css-px/inch — A4 is 794 css-px wide, so without
      // adjustment a 595-px wrapper only fills 75% of the printed
      // A4 page (right side empty). Use printToPDF's `scale` option
      // to zoom the rendered DOM by 96/72 so 1 wrapper-px maps to
      // 1 print pt and the wrapper fills the page edge-to-edge.
      const data = await wc.printToPDF({
        printBackground: true,
        landscape: false,
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        pageSize: 'A4',
        scale: 96 / 72,
      });
      return { ok: true, pdfBytes: new Uint8Array(data) };
    } finally {
      await wc.executeJavaScript('document.documentElement.classList.remove("printing-pdf"); document.body.classList.remove("printing-pdf");');
    }
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  }
});

/**
 * Open the OS default email composer with a recipient, subject, body,
 * and one PDF attachment. On macOS we use AppleScript to drive Mail.app
 * (mailto: URLs can't carry attachments). On Windows / Linux we save
 * the file and shell out to mailto: + reveal the attachment so the
 * user can drag it in (best we can do without a vendored MAPI binding).
 */
ipcMain.handle('app:sendMailWithAttachment', async (
  _event,
  args: { to: string; subject: string; body: string; attachmentBytes: Uint8Array; attachmentFileName: string },
): Promise<{ ok: boolean; error?: string }> => {
  try {
    const os = await import('os');
    const dir = path.join(os.tmpdir(), `pdfeditor-mail-${Date.now()}`);
    fs.mkdirSync(dir, { recursive: true });
    const safeName = (args.attachmentFileName || 'document.pdf').replace(/[\\/]/g, '_');
    const target = path.join(dir, safeName);
    fs.writeFileSync(target, Buffer.from(args.attachmentBytes));

    if (process.platform === 'darwin') {
      // AppleScript opens Mail.app with the attachment pre-loaded.
      const escapeOsa = (s: string): string => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const script = [
        'tell application "Mail"',
        '  activate',
        `  set newMsg to make new outgoing message with properties {visible:true, subject:"${escapeOsa(args.subject)}", content:"${escapeOsa(args.body)}\n\n"}`,
        '  tell newMsg',
        `    make new to recipient with properties {address:"${escapeOsa(args.to)}"}`,
        `    tell content to make new attachment with properties {file name:"${escapeOsa(target)}"} at after last paragraph`,
        '  end tell',
        'end tell',
      ].join('\n');
      const { spawn } = await import('child_process');
      await new Promise<void>((resolve, reject) => {
        const p = spawn('osascript', ['-e', script], { stdio: 'pipe' });
        let stderr = '';
        p.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
        p.on('error', reject);
        p.on('exit', (code: number) => code === 0 ? resolve() : reject(new Error(`osascript exited ${code}: ${stderr}`)));
      });
      return { ok: true };
    }
    // Other platforms: open mailto: and reveal the attachment in the
    // file manager so the user can attach it manually.
    const mailto = `mailto:${encodeURIComponent(args.to)}?subject=${encodeURIComponent(args.subject)}&body=${encodeURIComponent(args.body)}`;
    await shell.openExternal(mailto);
    shell.showItemInFolder(target);
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  }
});

/**
 * Generate a self-signed Digital ID (RSA keypair + X.509 cert) and return
 * it bundled as a password-protected PKCS#12 (.p12) blob. Mirrors what
 * Acrobat's "Create a new Digital ID" flow produces — the resulting cert
 * is fine for signing PDFs but won't be trusted by anyone outside this
 * machine until imported into their trust store.
 */
/**
 * PKCS#11 hardware-token support: detect tokens connected through a
 * vendor-supplied PKCS#11 module (e.g. opensc-pkcs11.so for CCID
 * smart cards / YubiKey PIV). Returns the slot list with token labels
 * and the certificates found in each slot.
 *
 * The user supplies the module path because PKCS#11 modules aren't
 * discoverable — Acrobat ships a curated registry; we ask the user to
 * point at their installed module.
 */
ipcMain.handle('app:pkcs11Detect', async (
  _event,
  modulePath: string,
): Promise<{
  ok: boolean;
  error?: string;
  slots?: Array<{
    slotId: string;
    description: string;
    tokenLabel: string | null;
    tokenSerial: string | null;
    certs: Array<{
      handle: string;
      subject: string;
      issuer: string;
      derBase64: string;
    }>;
  }>;
}> => {
  let pkcs11: any = null;
  try {
    const mod = await import('pkcs11js');
    const PKCS11 = (mod as any).PKCS11 ?? (mod as any).default?.PKCS11;
    if (!PKCS11) return { ok: false, error: 'pkcs11js module did not export PKCS11 class' };
    pkcs11 = new PKCS11();
    pkcs11.load(modulePath);
    pkcs11.C_Initialize();
    try {
      const slots = pkcs11.C_GetSlotList(true); // tokenPresent=true
      const out: any[] = [];
      for (const slot of slots) {
        const slotInfo = pkcs11.C_GetSlotInfo(slot);
        let tokenLabel: string | null = null;
        let tokenSerial: string | null = null;
        const certs: any[] = [];
        try {
          const ti = pkcs11.C_GetTokenInfo(slot);
          tokenLabel = (ti.label ?? '').trim() || null;
          tokenSerial = (ti.serialNumber ?? '').trim() || null;
        } catch {}
        // Open a public read-only session to enumerate certs.
        const session = pkcs11.C_OpenSession(slot, mod.CKF_SERIAL_SESSION as any);
        try {
          // CKO_CERTIFICATE = 1
          pkcs11.C_FindObjectsInit(session, [{ type: mod.CKA_CLASS, value: mod.CKO_CERTIFICATE }]);
          const handles = [];
          let h;
          while ((h = pkcs11.C_FindObjects(session))) handles.push(h);
          pkcs11.C_FindObjectsFinal(session);
          for (const h2 of handles) {
            try {
              const attrs = pkcs11.C_GetAttributeValue(session, h2, [
                { type: mod.CKA_VALUE },
                { type: mod.CKA_SUBJECT },
                { type: mod.CKA_ID },
              ]);
              const der: Buffer = attrs[0].value;
              const forgeMod: any = await import('node-forge');
              const forge: any = forgeMod.default ?? forgeMod;
              const certAsn1 = forge.asn1.fromDer(forge.util.createBuffer(der.toString('binary')));
              const cert = forge.pki.certificateFromAsn1(certAsn1);
              const dnToString = (attrs2: any[]): string =>
                attrs2.map((a: any) => `${a.shortName ?? a.name ?? a.type}=${a.value}`).join(', ');
              certs.push({
                handle: String(h2.toString('hex')),
                subject: dnToString(cert.subject?.attributes ?? []),
                issuer: dnToString(cert.issuer?.attributes ?? []),
                derBase64: der.toString('base64'),
              });
            } catch (certErr) {
              // Skip unparseable cert
            }
          }
        } finally {
          pkcs11.C_CloseSession(session);
        }
        out.push({
          slotId: String(slot.toString('hex')),
          description: (slotInfo.slotDescription ?? '').trim(),
          tokenLabel,
          tokenSerial,
          certs,
        });
      }
      return { ok: true, slots: out };
    } finally {
      try { pkcs11.C_Finalize(); } catch {}
    }
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  }
});

/**
 * Helper: sign a digest using a PKCS#11 token. Returns raw signature
 * bytes (RSA-PKCS1-v1_5). Called from app:pkcs11Sign IPC and from
 * within app:signPdf when externalPkcs11 is provided.
 */
async function pkcs11SignDigest(
  modulePath: string,
  slotIdHex: string,
  certHandleHex: string,
  pin: string,
  dataDigest: Uint8Array,
  digestAlg: 'sha256' | 'sha384' | 'sha512' = 'sha256',
): Promise<{ ok: boolean; signature?: Uint8Array; error?: string }> {
  let pkcs11: any = null;
  try {
    const mod = await import('pkcs11js');
    const PKCS11 = (mod as any).PKCS11 ?? (mod as any).default?.PKCS11;
    pkcs11 = new PKCS11();
    pkcs11.load(modulePath);
    pkcs11.C_Initialize();
    try {
      const slot = Buffer.from(slotIdHex, 'hex');
      const certHandle = Buffer.from(certHandleHex, 'hex');
      const session = pkcs11.C_OpenSession(
        slot,
        (mod.CKF_SERIAL_SESSION as any) | (mod.CKF_RW_SESSION as any),
      );
      try {
        pkcs11.C_Login(session, mod.CKU_USER as any, pin);
        try {
          const certAttrs = pkcs11.C_GetAttributeValue(session, certHandle, [{ type: mod.CKA_ID }]);
          const certId: Buffer = certAttrs[0].value;
          pkcs11.C_FindObjectsInit(session, [
            { type: mod.CKA_CLASS, value: mod.CKO_PRIVATE_KEY },
            { type: mod.CKA_ID, value: certId },
          ]);
          const keyHandle = pkcs11.C_FindObjects(session);
          pkcs11.C_FindObjectsFinal(session);
          if (!keyHandle) return { ok: false, error: 'No matching private key on the device for this cert' };
          // CKM_RSA_PKCS expects DigestInfo DER in input.
          const digestInfoPrefix: Record<string, number[]> = {
            sha256: [0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00, 0x04, 0x20],
            sha384: [0x30, 0x41, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x02, 0x05, 0x00, 0x04, 0x30],
            sha512: [0x30, 0x51, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x03, 0x05, 0x00, 0x04, 0x40],
          };
          const prefix = digestInfoPrefix[digestAlg];
          if (!prefix) return { ok: false, error: `Unsupported digest algorithm: ${digestAlg}` };
          const digestInfo = Buffer.concat([Buffer.from(prefix), Buffer.from(dataDigest)]);
          pkcs11.C_SignInit(session, { mechanism: mod.CKM_RSA_PKCS as any }, keyHandle);
          const sigBuf = Buffer.alloc(1024);
          const sig: Buffer = pkcs11.C_Sign(session, digestInfo, sigBuf);
          return { ok: true, signature: new Uint8Array(sig) };
        } finally {
          try { pkcs11.C_Logout(session); } catch {}
        }
      } finally {
        pkcs11.C_CloseSession(session);
      }
    } finally {
      try { pkcs11.C_Finalize(); } catch {}
    }
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  }
}

ipcMain.handle('app:pkcs11Sign', async (_event, modulePath, slotIdHex, certHandleHex, pin, dataDigest, digestAlg = 'sha256') =>
  pkcs11SignDigest(modulePath, slotIdHex, certHandleHex, pin, dataDigest, digestAlg));

ipcMain.handle('app:createPkcs12', async (
  _event,
  identity: {
    commonName: string;
    organization?: string;
    organizationalUnit?: string;
    countryName?: string;
    emailAddress?: string;
  },
  password: string,
  /** Validity period in days (default: 5 years) */
  validityDays: number = 365 * 5,
): Promise<{ ok: boolean; p12Bytes?: Uint8Array; error?: string }> => {
  try {
    const forgeMod: any = await import('node-forge');
    const forge: any = forgeMod.default ?? forgeMod;
    if (!identity.commonName?.trim()) {
      return { ok: false, error: 'Name (CN) is required' };
    }
    if (!password) {
      return { ok: false, error: 'Password is required' };
    }
    // 1. RSA 2048-bit keypair.
    const keys = forge.pki.rsa.generateKeyPair(2048);
    // 2. Self-signed X.509 cert with the identity attrs Acrobat uses.
    const cert = forge.pki.createCertificate();
    cert.publicKey = keys.publicKey;
    cert.serialNumber = '01' + Date.now().toString(16);
    cert.validity.notBefore = new Date();
    cert.validity.notAfter = new Date();
    cert.validity.notAfter.setDate(cert.validity.notBefore.getDate() + validityDays);
    const attrs: any[] = [{ name: 'commonName', value: identity.commonName }];
    if (identity.organization) attrs.push({ name: 'organizationName', value: identity.organization });
    if (identity.organizationalUnit) attrs.push({ name: 'organizationalUnitName', value: identity.organizationalUnit });
    if (identity.countryName) attrs.push({ name: 'countryName', value: identity.countryName });
    if (identity.emailAddress) attrs.push({ name: 'emailAddress', value: identity.emailAddress });
    cert.setSubject(attrs);
    cert.setIssuer(attrs); // self-signed: issuer = subject
    cert.setExtensions([
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, nonRepudiation: true, keyEncipherment: true },
      { name: 'extKeyUsage', emailProtection: true, clientAuth: true, codeSigning: true },
      { name: 'subjectKeyIdentifier' },
    ]);
    // 3. Self-sign with SHA-256.
    cert.sign(keys.privateKey, forge.md.sha256.create());
    // 4. Wrap key + cert into PKCS#12 (PFX).
    const p12Asn1 = forge.pkcs12.toPkcs12Asn1(
      keys.privateKey,
      [cert],
      password,
      { algorithm: '3des' },
    );
    const der = forge.asn1.toDer(p12Asn1).getBytes();
    const buf = Buffer.from(der, 'binary');
    return { ok: true, p12Bytes: new Uint8Array(buf) };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  }
});

ipcMain.handle('app:signPdf', async (
  _event,
  pdfBytes: Uint8Array,
  pkcs12Bytes: Uint8Array,
  password: string,
  options: {
    reason?: string;
    location?: string;
    name?: string;
    contactInfo?: string;
    /**
     * 'pades' (default): produce an ETSI EN 319 142-1 compliant signature
     *   with /SubFilter ETSI.CAdES.detached and a signing-certificate-v2
     *   signed attribute (RFC 5035) — works in Acrobat as PAdES-B-B.
     * 'pkcs7': legacy /SubFilter adbe.pkcs7.detached without
     *   signing-certificate-v2.
     */
    profile?: 'pades' | 'pkcs7';
    /**
     * RFC 3161 Time Stamp Authority URL. When provided AND profile='pades',
     * the resulting signature is upgraded to PAdES-B-T: a TimeStampToken
     * is added as an UNSIGNED attribute (id-aa-timeStampToken) on the
     * SignerInfo, timestamping the signature value (encryptedDigest).
     */
    tsaUrl?: string;
    /**
     * DocMDP certification signature options. When set, the signature is
     * marked as a CERTIFICATION signature (the first signature locking the
     * document) per ISO 32000-2 §12.8.2.4. Subsequent edits beyond the
     * permission level will invalidate the signature.
     *   permission 1: no changes allowed
     *   permission 2: form fill / sign / annotation create + delete + modify allowed
     *   permission 3: form fill / sign / annotation create allowed (no delete/modify)
     *
     * Only one certification signature is allowed per document. The catalog
     * /Perms /DocMDP entry is automatically set to point at this signature.
     */
    docMdp?: { permission: 1 | 2 | 3 };
    /**
     * FieldMDP transform method (§12.8.2.6 Table 259). Locks specific form
     * fields against modification once signed — modifications to the listed
     * fields invalidate the signature. Distinct from DocMDP which protects
     * the whole document.
     *   action='All':     all fields locked
     *   action='Include': only the listed fields are locked
     *   action='Exclude': all fields EXCEPT the listed ones are locked
     */
    fieldMdp?: {
      action: 'All' | 'Include' | 'Exclude';
      /** Fully-qualified field names. Required when action is Include or Exclude. */
      fields?: string[];
    };
    /**
     * Signature field lock dict (§12.7.5.5 Table 236). Attached to the new
     * Sig field's /Lock entry; triggers a FieldMDP transform automatically
     * when this field is signed. Pre-bakes the lock parameters so a server
     * can deliver "this field, when signed, locks fields X/Y/Z."
     *
     * If both `fieldMdp` and `lock` are provided they are independent — the
     * /Reference array is driven by fieldMdp + docMdp; /Lock is descriptive
     * metadata on the field for downstream signers.
     */
    lock?: {
      action: 'All' | 'Include' | 'Exclude';
      fields?: string[];
      /** PDF 2.0: 1=no changes, 2=fill+annot, 3=fill only (mirror DocMDP P) */
      permission?: 1 | 2 | 3;
    };
    /**
     * Signature seed value dict (§12.7.5.5 Table 237). Author-imposed
     * constraints on how a downstream signer must produce the signature
     * for THIS field. We accept a subset of the spec keys — the most common
     * ones in PAdES workflows. The Ff flag word selects which entries are
     * required (1) vs hints (0); we default to no required flags.
     */
    seedValue?: {
      filter?: string;                                // /Filter — required handler
      subFilter?: string[];                            // /SubFilter — acceptable subfilters
      digestMethod?: Array<'SHA256' | 'SHA384' | 'SHA512' | 'RIPEMD160'>;
      v?: 1 | 2 | 3;                                   // /V — parser-version
      reasons?: string[];                              // /Reasons
      mdp?: { p: 0 | 1 | 2 | 3 };                      // /MDP /P (0=approval, 1-3=cert)
      timeStampUrl?: string;                           // /TimeStamp /URL (no required flag)
      addRevInfo?: boolean;                            // /AddRevInfo
      lockDocument?: 'true' | 'false' | 'auto';        // PDF 2.0
      appearanceFilter?: string;                       // PDF 2.0
      /** Ff flag bits — bit 1=Filter required, 2=SubFilter, 3=V, etc. (Table 237). */
      ff?: number;
      /**
       * Cert seed value sub-dict (§12.7.5.5 Table 238). Constrains the cert
       * chain a downstream signer may use. All fields are optional; the Ff
       * flag word selects required (1) vs hint (0) per entry.
       */
      cert?: {
        /** Acceptable signing certs as DER bytes. Each entry is a hex string. */
        subject?: Uint8Array[];
        /**
         * Acceptable subject DNs (RFC 5280). Each entry is an object whose
         * keys are RFC 4514 short attribute names ('cn', 'o', 'c', etc.) and
         * values are strings. Matching is by attribute equality.
         */
        subjectDN?: Array<Record<string, string>>;
        /**
         * Acceptable key usage 9-character strings — per position digitalSignature
         * /nonRepudiation/keyEncipherment/dataEncipherment/keyAgreement/keyCertSign
         * /cRLSign/encipherOnly/decipherOnly with each char '0' (forbidden), '1'
         * (required), or 'X' (either).
         */
        keyUsage?: string[];
        /** Acceptable issuer DER bytes. */
        issuer?: Uint8Array[];
        /** Acceptable certificate-policy OIDs. Only valid when issuer is present. */
        oid?: string[];
        /** URL for credential enrolment (when no acceptable cert exists). */
        url?: string;
        /** /URLType name — typically 'Browser' (default). */
        urlType?: string;
        /** Cert-dict /Ff flags — bit 1=Subject, 2=Issuer, 3=OID, 4=SubjectDN, 6=KeyUsage, 7=URL */
        ff?: number;
      };
      /**
       * /LegalAttestation array — text strings asserting legal/regulatory
       * statements about the signing context.
       */
      legalAttestation?: string[];
      /**
       * CAdES policy identification (PDF 2.0). Only meaningful when SubFilter
       * is ETSI.CAdES.detached.
       */
      cadesPolicy?: {
        /** /SignaturePolicyOID — dotted OID string. */
        oid?: string;
        /** /SignaturePolicyHashValue — hex bytes of the policy's hash. */
        hashValue?: Uint8Array;
        /** /SignaturePolicyHashAlgorithm — name (SHA256/SHA384/SHA512). */
        hashAlgorithm?: 'SHA256' | 'SHA384' | 'SHA512';
        /** /CommitmentType — array of OID names per ETSI EN 319 122. */
        commitmentType?: string[];
      };
    };
    /**
     * Revocation information to embed as a SIGNED CMS attribute on the
     * SignerInfo per ISO 32000-2:2020 §12.8.3.3.2. The OID
     * 1.2.840.113583.1.1.8 (adbe-revocationInfoArchival) carries
     * RevocationInfoArchival ::= SEQUENCE {
     *   crl  [0] EXPLICIT SEQUENCE OF CertificateList OPTIONAL,
     *   ocsp [1] EXPLICIT SEQUENCE OF OCSPResponse OPTIONAL,
     *   otherRevInfo [2] EXPLICIT SEQUENCE OF OtherRevInfo OPTIONAL
     * }
     * This is an alternative to DSS (which is document-level, post-signing);
     * adbe-revocationInfoArchival is bound to the signature itself and is
     * tamper-evident under the signing key.
     */
    revocationInfo?: {
      /** DER bytes of one or more X.509 CertificateList structures (CRL). */
      crls?: Uint8Array[];
      /** DER bytes of one or more RFC 6960 OCSPResponse structures. */
      ocsps?: Uint8Array[];
    };
    /**
     * Digest algorithm for the signature's messageDigest + signedAttrs
     * hash per ISO/TS 32001:2022. Default 'SHA-256'. PDF 2.0 base supports
     * SHA-256/384/512; ISO/TS 32001 adds SHA3-256/384/512 + SHAKE256
     * (FIPS PUB 202).
     */
    digestAlgorithm?: 'SHA-256' | 'SHA-384' | 'SHA-512' | 'SHA3-256' | 'SHA3-384' | 'SHA3-512' | 'SHAKE256';
    /**
     * Force a particular signing algorithm. Default = auto-detect from the
     * PKCS#12 key type.
     *   'RSA'         — RSASSA-PKCS1-v1_5 (default for RSA keys)
     *   'ECDSA'       — Elliptic Curve DSA (ISO/TS 32002 §5.1.3 supported curves)
     *   'EdDSA'       — Edwards-Curve DSA (Ed25519 with SHA-512, Ed448 with SHAKE256)
     */
    signatureAlgorithm?: 'RSA' | 'ECDSA' | 'EdDSA';
    /**
     * External RSA signing via a PKCS#11 hardware token. When set, the
     * pkcs12Bytes/password parameters are ignored — the cert is taken
     * from `certDerBase64` and the final signature is computed by a
     * call into the pkcs11 module, leaving the private key on the
     * device.
     */
    externalPkcs11?: {
      modulePath: string;
      slotId: string;
      certHandle: string;
      pin: string;
      certDerBase64: string;
    };
  } = {},
): Promise<{ ok: boolean; signedBytes?: Uint8Array; error?: string }> => {
  const profile = options.profile ?? 'pades';
  // Parse PKCS#12 to get the signing key + certificate. node-forge is CJS,
  // so under Vite-bundled main the dynamic import returns { default: <ns> }
  // and `forge.asn1` is undefined. Unwrap the default if present.
  const forgeMod: any = await import('node-forge');
  const forge: any = forgeMod.default ?? forgeMod;
  try {
    let cert: any;
    let privateKey: any = null;
    if (options.externalPkcs11) {
      // Hardware-token path: the cert came from app:pkcs11Detect. The
      // private key stays on the device — we'll route the final RSA
      // sign call through app:pkcs11Sign below.
      const certDer = Buffer.from(options.externalPkcs11.certDerBase64, 'base64');
      const certAsn1 = forge.asn1.fromDer(forge.util.createBuffer(certDer.toString('binary')));
      cert = forge.pki.certificateFromAsn1(certAsn1);
    } else {
      const p12Asn1 = forge.asn1.fromDer(forge.util.createBuffer(Buffer.from(pkcs12Bytes).toString('binary')));
      const p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, password);
      const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag];
      const keyBags = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]
        ?? p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag];
      if (!certBags?.length || !keyBags?.length) {
        return { ok: false, error: 'PKCS#12 bundle missing certificate or private key' };
      }
      cert = certBags[0].cert!;
      privateKey = keyBags[0].key!;
    }
    // Derive the signer's display name from the cert's subject CN — used
    // as the default for /Name when the dialog leaves it blank, so we
    // don't fall back to a placeholder like "AnyEditor User".
    const certCn: string | undefined = (cert.subject?.attributes ?? [])
      .find((a: any) => a.shortName === 'CN' || a.name === 'commonName')
      ?.value;

    // Build the signature dictionary placeholder. The /Contents value must be
    // the maximum size we'll allocate for the PKCS#7 SignedData (allocated as
    // hex-encoded zeros that we'll later overwrite).
    const SIG_PLACEHOLDER_SIZE = 16384; // bytes of hex (i.e. 8KB binary) — generous

    // Build an incremental update with:
    //   * a new Sig field annotation on page 0
    //   * an updated /AcroForm with /Fields including the sig field
    //   * the signature dict itself with /Contents <00...00> placeholder + ByteRange placeholder
    // We then compute byte ranges, hash, sign with PKCS#7, and patch Contents.

    // For brevity, this simplified implementation only supports adding a
    // signature to an unsigned PDF without an existing AcroForm.

    const PDF_END = pdfBytes.length;
    const enc = (s: string) => new TextEncoder().encode(s);

    // Allocate object numbers by parsing the original /Size. Search from the
    // end of the file so we land on the LAST trailer for already-updated PDFs
    // (each incremental update appends its own startxref/trailer).
    const tail = Buffer.from(pdfBytes).subarray(Math.max(0, pdfBytes.length - 16384)).toString('latin1');
    const startxrefMatches = [...tail.matchAll(/startxref\s+(\d+)/g)];
    if (startxrefMatches.length === 0) {
      return { ok: false, error: 'Could not parse PDF trailer for signing' };
    }
    const lastStartxref = startxrefMatches[startxrefMatches.length - 1];
    const startxref = parseInt(lastStartxref[1]);
    // Trailer for the last update is between the last "trailer" keyword and
    // the last startxref. Take the substring after the last trailer keyword.
    const lastTrailerIdx = tail.lastIndexOf('trailer', lastStartxref.index ?? tail.length);
    const trailerSlice = lastTrailerIdx >= 0 ? tail.slice(lastTrailerIdx) : tail;
    const sizeMatch = trailerSlice.match(/\/Size\s+(\d+)/);
    const rootMatch = trailerSlice.match(/\/Root\s+(\d+\s+\d+\s+R)/);
    const infoMatch = trailerSlice.match(/\/Info\s+(\d+\s+\d+\s+R)/);
    const idMatch = trailerSlice.match(/\/ID\s*(\[[^\]]*\])/);
    if (!sizeMatch || !rootMatch) {
      return { ok: false, error: 'Could not parse PDF trailer for signing' };
    }
    const size = parseInt(sizeMatch[1]);
    const rootRef = rootMatch[1];
    const infoRef = infoMatch ? infoMatch[1] : null;
    const idArr = idMatch ? idMatch[1] : null;

    // We'll allocate three new objects: AcroForm dict, Sig field, Sig dict.
    const acroFormNum = size;
    const sigFieldNum = size + 1;
    const sigDictNum = size + 2;

    const sigPlaceholder = '0'.repeat(SIG_PLACEHOLDER_SIZE);
    const dateStr = (() => {
      const d = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      return `D:${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
    })();

    // Build the signature object body. /ByteRange placeholder uses 10-digit
    // padded integers so we can patch them after we know the actual offsets.
    const brPlaceholder = '/ByteRange [0000000000 0000000000 0000000000 0000000000]';
    const escape = (s: string | undefined) => (s ? `(${s.replace(/\\/g, '\\\\').replace(/[()]/g, '\\$&')})` : '()');
    const subFilter = profile === 'pades' ? 'ETSI.CAdES.detached' : 'adbe.pkcs7.detached';

    // /Reference array — composes one or more SigRef entries per
    // §12.8.2.2 Table 256. We build DocMDP and/or FieldMDP transforms.
    const refs: string[] = [];
    // /DigestMethod on each /Reference per §12.8.1 Table 256. PDF 2.0
    // deprecates MD5 and SHA-1; we use SHA-256 to match our CMS digest.
    const refDigestMethod = '/DigestMethod /SHA256 ';
    if (options.docMdp) {
      const p = options.docMdp.permission;
      if (p !== 1 && p !== 2 && p !== 3) {
        return { ok: false, error: `Invalid docMdp permission ${p}; must be 1, 2, or 3` };
      }
      refs.push(
        `<<` +
        `/Type /SigRef ` +
        `/TransformMethod /DocMDP ` +
        `/TransformParams << /Type /TransformParams /V /1.2 /P ${p} >> ` +
        `/Data __ROOT_REF_PLACEHOLDER__ ` +
        refDigestMethod +
        `>>`
      );
    }
    if (options.fieldMdp) {
      const action = options.fieldMdp.action;
      if (action !== 'All' && action !== 'Include' && action !== 'Exclude') {
        return { ok: false, error: `Invalid fieldMdp action "${action}"; must be All/Include/Exclude` };
      }
      if ((action === 'Include' || action === 'Exclude') && !options.fieldMdp.fields?.length) {
        return { ok: false, error: `fieldMdp action="${action}" requires non-empty fields[]` };
      }
      let tp = `<< /Type /TransformParams /V /1.2 /Action /${action}`;
      if (options.fieldMdp.fields?.length) {
        const fieldArr = options.fieldMdp.fields.map(escape).join(' ');
        tp += ` /Fields [${fieldArr}]`;
      }
      tp += ' >>';
      refs.push(
        `<<` +
        `/Type /SigRef ` +
        `/TransformMethod /FieldMDP ` +
        `/TransformParams ${tp} ` +
        `/Data __ROOT_REF_PLACEHOLDER__ ` +
        refDigestMethod +
        `>>`
      );
    }
    let referenceArrayLine = refs.length ? `/Reference [${refs.join(' ')}]\n` : '';

    // Substitute the rootRef into the DocMDP /Data entry now that we know it.
    referenceArrayLine = referenceArrayLine.replace('__ROOT_REF_PLACEHOLDER__', rootRef);

    // Pre-allocated /Changes counters per §12.8.1: [pages-altered,
    // fields-altered, fields-filled-in]. Always zeros at sign time —
    // any future incremental update will increment these to communicate
    // what changed under the signature's permissions.
    const changesLine = `/Changes [0 0 0]\n`;

    // /R 1 + /V 1 mark the signature as a Reference-aware (transform-
    // method-using) signature. /R is a deprecated handler revision that
    // PDF 2.0 readers tolerate; /V=1 declares /Reference is critical so
    // older readers refuse to ignore the transforms. Approval signatures
    // without /Reference get /V=0 (default) so we omit it.
    const rvLines = refs.length ? `/R 1\n/V 1\n` : '';

    // /Prop_Build per §12.8.6 Table 263. The Adobe convention is to surface
    // the signing software so verifiers can correlate signature artifacts
    // with a known producer.
    const propBuildLine =
      `/Prop_Build << ` +
        `/Filter << /Name /Adobe.PPKLite /R 100 /Date (${dateStr}) >> ` +
        `/PubSec << /Date (${dateStr}) /NonEFontNoWarn true >> ` +
        `/App << /Name /PDFEditor /R 0x10000 /TrustedMode true >> ` +
      `>>\n`;

    const sigDictBody =
      `${sigDictNum} 0 obj\n<<\n` +
      `/Type /Sig\n/Filter /Adobe.PPKLite\n/SubFilter /${subFilter}\n` +
      `/Name ${escape(options.name ?? certCn ?? 'AnyEditor User')}\n` +
      `/Reason ${escape(options.reason ?? 'Document approval')}\n` +
      `/Location ${escape(options.location ?? '')}\n` +
      `/ContactInfo ${escape(options.contactInfo ?? '')}\n` +
      `/M (${dateStr})\n` +
      rvLines +
      referenceArrayLine +
      changesLine +
      propBuildLine +
      `${brPlaceholder}\n` +
      `/Contents <${sigPlaceholder}>\n` +
      `>>\nendobj\n`;

    const sigFieldBody =
      `${sigFieldNum} 0 obj\n<<\n` +
      `/FT /Sig\n/Type /Annot\n/Subtype /Widget\n/F 132\n` +
      `/T (Signature1)\n` +
      `/V ${sigDictNum} 0 R\n` +
      `/Rect [0 0 0 0]\n` +
      `>>\nendobj\n`;

    const acroFormBody =
      `${acroFormNum} 0 obj\n<<\n` +
      `/SigFlags 3\n/Fields [${sigFieldNum} 0 R]\n` +
      `>>\nendobj\n`;

    // Walk the /Root dict to add /AcroForm. Read the actual generation number
    // from the trailer's /Root reference (rootRef = "<num> <gen> R"), and
    // locate the catalog object using both num + gen so non-zero-gen catalogs
    // are handled correctly (C3).
    const rootParts = rootRef.split(/\s+/);
    const rootRefNum = parseInt(rootParts[0]);
    const rootRefGen = parseInt(rootParts[1] ?? '0');
    const fullText = Buffer.from(pdfBytes).toString('latin1');
    const rootObjRegex = new RegExp(`${rootRefNum}\\s+${rootRefGen}\\s+obj\\s*([\\s\\S]*?)\\s*endobj`);
    const rootObjMatch = fullText.match(rootObjRegex);

    // Parse existing /AcroForm reference from the catalog if present (P13).
    // If the catalog already references an AcroForm, we must merge our new
    // sig field into the existing /Fields array rather than overwriting it
    // (which would silently drop every existing form field).
    let existingAcroFormRef: { num: number; gen: number } | null = null;
    let existingAcroFormInline: string | null = null;
    if (rootObjMatch) {
      const refMatch = rootObjMatch[1].match(/\/AcroForm\s+(\d+)\s+(\d+)\s+R/);
      if (refMatch) {
        existingAcroFormRef = { num: parseInt(refMatch[1]), gen: parseInt(refMatch[2]) };
      } else {
        const inlineMatch = rootObjMatch[1].match(/\/AcroForm\s*<<([\s\S]*?)>>/);
        if (inlineMatch) existingAcroFormInline = inlineMatch[1];
      }
    }

    // Build the AcroForm object body. If an existing AcroForm exists, fetch
    // and merge its /Fields and /SigFlags entries.
    let acroFormBodyFinal = acroFormBody;
    let fieldsArrayBody: string | null = null;
    let fieldsArrayRef: { num: number; gen: number } | null = null;
    if (existingAcroFormRef) {
      const af = existingAcroFormRef;
      const afRegex = new RegExp(`${af.num}\\s+${af.gen}\\s+obj\\s*<<([\\s\\S]*?)>>\\s*endobj`);
      const afMatch = fullText.match(afRegex);
      if (afMatch) {
        const afBody = afMatch[1];
        let fieldsMatch = afBody.match(/\/Fields\s*\[([\s\S]*?)\]/);
        const fieldsIndirect = afBody.match(/\/Fields\s+(\d+)\s+(\d+)\s+R/);
        // If /Fields is an indirect reference, follow it, fetch the array's
        // contents, and re-emit the array object with our sig field appended.
        // This is the common case for PDFs that already have form fields.
        if (fieldsIndirect && !fieldsMatch) {
          const fNum = parseInt(fieldsIndirect[1]);
          const fGen = parseInt(fieldsIndirect[2]);
          fieldsArrayRef = { num: fNum, gen: fGen };
          const arrRegex = new RegExp(`${fNum}\\s+${fGen}\\s+obj\\s*([\\s\\S]*?)\\s*endobj`);
          const arrMatchOuter = fullText.match(arrRegex);
          if (arrMatchOuter) {
            const arrInner = arrMatchOuter[1].trim();
            const arrInnerMatch = arrInner.match(/^\[([\s\S]*?)\]\s*$/);
            if (arrInnerMatch) {
              fieldsMatch = ['', arrInnerMatch[1]] as RegExpMatchArray;
            }
          }
          if (!fieldsMatch) {
            return {
              ok: false,
              error: `Could not follow /Fields indirect reference ${fNum} ${fGen} R`,
            };
          }
        }
        const sigFlagsMatch = afBody.match(/\/SigFlags\s+(\d+)/);
        const existingFields = fieldsMatch ? fieldsMatch[1].trim() : '';
        const newFields = existingFields
          ? `${existingFields} ${sigFieldNum} 0 R`
          : `${sigFieldNum} 0 R`;
        const newSigFlags = Math.max(parseInt(sigFlagsMatch?.[1] ?? '0'), 3);
        // Re-emit the AcroForm preserving everything else but replacing
        // /Fields and /SigFlags entries.
        let preserved = afBody
          .replace(/\/Fields\s*\[[\s\S]*?\]/, '')
          .replace(/\/Fields\s+\d+\s+\d+\s+R/, '')
          .replace(/\/SigFlags\s+\d+/, '')
          .trim();
        if (fieldsArrayRef) {
          // Preserve the indirect reference; emit the array object separately.
          acroFormBodyFinal =
            `${af.num} ${af.gen} obj\n<<\n` +
            (preserved ? `${preserved}\n` : '') +
            `/SigFlags ${newSigFlags}\n/Fields ${fieldsArrayRef.num} ${fieldsArrayRef.gen} R\n` +
            `>>\nendobj\n`;
          fieldsArrayBody =
            `${fieldsArrayRef.num} ${fieldsArrayRef.gen} obj\n[${newFields}]\nendobj\n`;
        } else {
          // Inline /Fields array
          acroFormBodyFinal =
            `${af.num} ${af.gen} obj\n<<\n` +
            (preserved ? `${preserved}\n` : '') +
            `/SigFlags ${newSigFlags}\n/Fields [${newFields}]\n` +
            `>>\nendobj\n`;
        }
      }
    } else if (existingAcroFormInline) {
      return { ok: false, error: 'Inline /AcroForm in catalog is not supported; convert to indirect reference first' };
    }

    // The acroform num to reference from the catalog: existing num if we're
    // rewriting an existing object, otherwise the freshly-allocated one.
    const finalAcroFormNum = existingAcroFormRef?.num ?? acroFormNum;
    const finalAcroFormGen = existingAcroFormRef?.gen ?? 0;

    // Build the catalog replacement. If catalog already has /AcroForm, leave
    // it alone (we just rewrote the object it points to). Otherwise add the
    // /AcroForm key. For DocMDP certification, ALSO add /Perms /DocMDP
    // pointing at the signature dict (per ISO 32000-2 §12.8.6 Table 263).
    let catalogReplacement = '';
    const permsLine = options.docMdp
      ? `/Perms << /DocMDP ${sigDictNum} 0 R >>`
      : '';
    if (rootObjMatch) {
      const inner = rootObjMatch[1];
      if (existingAcroFormRef && !options.docMdp) {
        // Already references AcroForm and no DocMDP needed — skip catalog rewrite.
        catalogReplacement = '';
      } else {
        let newInner = inner;
        if (!existingAcroFormRef) {
          newInner = newInner.replace(/>>\s*$/, `/AcroForm ${finalAcroFormNum} 0 R\n>>`);
        }
        if (options.docMdp) {
          // If a /Perms entry already exists, replace its DocMDP sub-entry;
          // otherwise inject /Perms.
          if (/\/Perms\s*<<[\s\S]*?>>/.test(newInner)) {
            newInner = newInner.replace(
              /\/Perms\s*<<([\s\S]*?)>>/,
              (_match, body) => {
                let inner = body;
                if (/\/DocMDP\s+\d+\s+\d+\s+R/.test(inner)) {
                  inner = inner.replace(/\/DocMDP\s+\d+\s+\d+\s+R/, `/DocMDP ${sigDictNum} 0 R`);
                } else {
                  inner = inner.trim() + ` /DocMDP ${sigDictNum} 0 R`;
                }
                return `/Perms <<${inner}>>`;
              },
            );
          } else {
            newInner = newInner.replace(/>>\s*$/, `${permsLine}\n>>`);
          }
        }
        catalogReplacement = `${rootRefNum} ${rootRefGen} obj\n${newInner}\nendobj\n`;
      }
    } else {
      // Catalog object not located — synthesize a minimal one. This is
      // best-effort and may drop catalog entries; warn loudly.
      console.warn('[signPdf] Could not locate catalog object; synthesizing a minimal replacement (some catalog entries may be lost)');
      catalogReplacement =
        `${rootRefNum} ${rootRefGen} obj\n<< /Type /Catalog /AcroForm ${finalAcroFormNum} 0 R` +
        (options.docMdp ? ` ${permsLine}` : '') +
        ` >>\nendobj\n`;
    }

    // P10: Add the Sig widget annotation to page 0's /Annots so it's visible
    // in the document. We find the first /Type /Page object in the file and
    // re-emit it with the sig field ref appended to /Annots (creating /Annots
    // if missing). This is a best-effort textual rewrite.
    let pageReplacement = '';
    let pageRefNum = 0;
    let pageRefGen = 0;
    {
      const pageRegex = /(\d+)\s+(\d+)\s+obj\s*<<([\s\S]*?)>>\s*endobj/g;
      let pm: RegExpExecArray | null;
      while ((pm = pageRegex.exec(fullText))) {
        const body = pm[3];
        if (!/\/Type\s*\/Page(?!\w)/.test(body)) continue;
        // Skip /Pages tree nodes
        if (/\/Type\s*\/Pages/.test(body)) continue;
        pageRefNum = parseInt(pm[1]);
        pageRefGen = parseInt(pm[2]);
        const annotsMatch = body.match(/\/Annots\s*\[([\s\S]*?)\]/);
        let newBody: string;
        if (annotsMatch) {
          const inside = annotsMatch[1].trim();
          const replaced = inside ? `${inside} ${sigFieldNum} 0 R` : `${sigFieldNum} 0 R`;
          newBody = body.replace(/\/Annots\s*\[[\s\S]*?\]/, `/Annots [${replaced}]`);
        } else {
          newBody = body.replace(/>>\s*$/, '').trimEnd() + `\n/Annots [${sigFieldNum} 0 R]\n`;
          // restore closing
          newBody = `${newBody}`;
        }
        pageReplacement = `${pageRefNum} ${pageRefGen} obj\n<<${newBody}>>\nendobj\n`;
        break;
      }
    }

    // Build optional /Lock dict (§12.7.5.5 Table 236). When the field is
    // signed, this triggers an automatic FieldMDP transform with these params.
    let lockEntry = '';
    if (options.lock) {
      const action = options.lock.action;
      if (action !== 'All' && action !== 'Include' && action !== 'Exclude') {
        return { ok: false, error: `Invalid lock action "${action}"; must be All/Include/Exclude` };
      }
      if ((action === 'Include' || action === 'Exclude') && !options.lock.fields?.length) {
        return { ok: false, error: `lock action="${action}" requires non-empty fields[]` };
      }
      let lock = `<< /Type /SigFieldLock /Action /${action}`;
      if (options.lock.fields?.length) {
        lock += ` /Fields [${options.lock.fields.map(escape).join(' ')}]`;
      }
      if (options.lock.permission) {
        lock += ` /P ${options.lock.permission}`;
      }
      lock += ' >>';
      lockEntry = `/Lock ${lock}\n`;
    }

    // Build optional /SV seed value dict (§12.7.5.5 Table 237). The Ff flags
    // word selects which sub-entries are required (1) vs hints (0).
    let svEntry = '';
    if (options.seedValue) {
      const sv = options.seedValue;
      const algOidName: Record<string, string> = {
        SHA256: 'SHA256', SHA384: 'SHA384', SHA512: 'SHA512', RIPEMD160: 'RIPEMD160',
      };
      let svParts = `<< /Type /SV`;
      if (sv.filter) svParts += ` /Filter /${sv.filter}`;
      if (sv.subFilter?.length) {
        svParts += ` /SubFilter [${sv.subFilter.map((s) => `/${s}`).join(' ')}]`;
      }
      if (sv.digestMethod?.length) {
        svParts += ` /DigestMethod [${sv.digestMethod.map((d) => `/${algOidName[d] ?? d}`).join(' ')}]`;
      }
      if (typeof sv.v === 'number') svParts += ` /V ${sv.v}`;
      if (sv.reasons?.length) {
        svParts += ` /Reasons [${sv.reasons.map(escape).join(' ')}]`;
      }
      if (sv.mdp) {
        svParts += ` /MDP << /P ${sv.mdp.p} >>`;
      }
      if (sv.timeStampUrl) {
        svParts += ` /TimeStamp << /URL ${escape(sv.timeStampUrl)} >>`;
      }
      if (typeof sv.addRevInfo === 'boolean') {
        svParts += ` /AddRevInfo ${sv.addRevInfo ? 'true' : 'false'}`;
      }
      if (sv.lockDocument) {
        // /LockDocument values are names, not booleans (PDF 2.0 §12.7.5.5)
        svParts += ` /LockDocument /${sv.lockDocument}`;
      }
      if (sv.appearanceFilter) svParts += ` /AppearanceFilter ${escape(sv.appearanceFilter)}`;
      if (typeof sv.ff === 'number') svParts += ` /Ff ${sv.ff}`;

      // Cert seed value sub-dict (§12.7.5.5 Table 238)
      if (sv.cert) {
        const c = sv.cert;
        const hexBytes = (b: Uint8Array): string =>
          `<${Buffer.from(b).toString('hex').toUpperCase()}>`;
        let cert = '<< /Type /SVCert';
        if (c.subject?.length) {
          cert += ` /Subject [${c.subject.map(hexBytes).join(' ')}]`;
        }
        if (c.subjectDN?.length) {
          // Each DN is a dict with RFC 5280 attribute keys mapped to text strings
          const dns = c.subjectDN
            .map((dn) => {
              const entries = Object.entries(dn)
                .map(([k, v]) => `/${k} ${escape(v)}`)
                .join(' ');
              return `<< ${entries} >>`;
            })
            .join(' ');
          cert += ` /SubjectDN [${dns}]`;
        }
        if (c.keyUsage?.length) {
          // Validate each entry is exactly 9 chars of [0,1,X] before emitting.
          for (const ku of c.keyUsage) {
            if (!/^[01X]{9}$/.test(ku)) {
              return { ok: false, error: `seedValue.cert.keyUsage entry "${ku}" must be 9 chars of [0,1,X]` };
            }
          }
          cert += ` /KeyUsage [${c.keyUsage.map((s) => escape(s)).join(' ')}]`;
        }
        if (c.issuer?.length) {
          cert += ` /Issuer [${c.issuer.map(hexBytes).join(' ')}]`;
        }
        if (c.oid?.length) {
          // Per spec, /OID is only valid when /Issuer is present.
          if (!c.issuer?.length) {
            return { ok: false, error: 'seedValue.cert.oid requires seedValue.cert.issuer per §12.7.5.5' };
          }
          cert += ` /OID [${c.oid.map((o) => escape(o)).join(' ')}]`;
        }
        if (c.url) {
          cert += ` /URL ${escape(c.url)}`;
          if (c.urlType) cert += ` /URLType /${c.urlType}`;
        }
        if (typeof c.ff === 'number') cert += ` /Ff ${c.ff}`;
        cert += ' >>';
        svParts += ` /Cert ${cert}`;
      }

      // /LegalAttestation array
      if (sv.legalAttestation?.length) {
        svParts += ` /LegalAttestation [${sv.legalAttestation.map((s) => escape(s)).join(' ')}]`;
      }

      // CAdES policy identification (PDF 2.0)
      if (sv.cadesPolicy) {
        const cp = sv.cadesPolicy;
        if (cp.oid) svParts += ` /SignaturePolicyOID ${escape(cp.oid)}`;
        if (cp.hashValue?.length) {
          svParts += ` /SignaturePolicyHashValue <${Buffer.from(cp.hashValue).toString('hex').toUpperCase()}>`;
        }
        if (cp.hashAlgorithm) {
          svParts += ` /SignaturePolicyHashAlgorithm /${cp.hashAlgorithm}`;
        }
        if (cp.commitmentType?.length) {
          svParts += ` /CommitmentType [${cp.commitmentType.map((c) => `/${c}`).join(' ')}]`;
        }
      }

      svParts += ' >>';
      svEntry = `/SV ${svParts}\n`;
    }

    // Make the sig widget reference back to its parent page so widgets render
    // with proper page association (PDF 2.0 §12.5.6.19 /P).
    const sigFieldBodyWithP =
      `${sigFieldNum} 0 obj\n<<\n` +
      `/FT /Sig\n/Type /Annot\n/Subtype /Widget\n/F 132\n` +
      `/T (Signature1)\n` +
      `/V ${sigDictNum} 0 R\n` +
      `/Rect [0 0 0 0]\n` +
      (pageRefNum > 0 ? `/P ${pageRefNum} ${pageRefGen} R\n` : '') +
      lockEntry +
      svEntry +
      `>>\nendobj\n`;

    // Compose appended body
    const eolPad = pdfBytes[pdfBytes.length - 1] === 0x0a ? '' : '\n';
    let appended = eolPad;

    const offsets: Record<string, number> = {};
    const refsWritten: Array<{ num: number; gen: number }> = [];

    // Always emit the AcroForm object (either fresh or merged-rewrite of existing)
    offsets[`${finalAcroFormNum}.${finalAcroFormGen}`] = PDF_END + appended.length;
    appended += acroFormBodyFinal;
    refsWritten.push({ num: finalAcroFormNum, gen: finalAcroFormGen });

    offsets[`${sigFieldNum}.0`] = PDF_END + appended.length;
    appended += sigFieldBodyWithP;
    refsWritten.push({ num: sigFieldNum, gen: 0 });

    offsets[`${sigDictNum}.0`] = PDF_END + appended.length;
    const sigDictStart = PDF_END + appended.length;
    appended += sigDictBody;
    refsWritten.push({ num: sigDictNum, gen: 0 });

    if (catalogReplacement) {
      offsets[`${rootRefNum}.${rootRefGen}`] = PDF_END + appended.length;
      appended += catalogReplacement;
      refsWritten.push({ num: rootRefNum, gen: rootRefGen });
    }

    if (pageReplacement) {
      offsets[`${pageRefNum}.${pageRefGen}`] = PDF_END + appended.length;
      appended += pageReplacement;
      refsWritten.push({ num: pageRefNum, gen: pageRefGen });
    }

    if (fieldsArrayBody && fieldsArrayRef) {
      offsets[`${fieldsArrayRef.num}.${fieldsArrayRef.gen}`] = PDF_END + appended.length;
      appended += fieldsArrayBody;
      refsWritten.push({ num: fieldsArrayRef.num, gen: fieldsArrayRef.gen });
    }

    // Build xref. New /Size = max(orig size, max(refnum)+1)
    const maxRef = refsWritten.reduce((m, r) => Math.max(m, r.num), 0);
    const newSize = Math.max(size, maxRef + 1);
    let xrefBody = 'xref\n0 1\n0000000000 65535 f \n';
    const sortedRefs = [...refsWritten].sort((a, b) => a.num - b.num);
    let i = 0;
    while (i < sortedRefs.length) {
      let j = i;
      while (j + 1 < sortedRefs.length && sortedRefs[j + 1].num === sortedRefs[j].num + 1) j++;
      xrefBody += `${sortedRefs[i].num} ${j - i + 1}\n`;
      for (let k = i; k <= j; k++) {
        const r = sortedRefs[k];
        const off = offsets[`${r.num}.${r.gen}`];
        xrefBody += `${String(off).padStart(10, '0')} ${String(r.gen).padStart(5, '0')} n \n`;
      }
      i = j + 1;
    }
    const xrefStart = PDF_END + appended.length;
    appended += xrefBody;
    // Trailer: preserve /ID and /Info from the original (P3/P4)
    let trailerStr = `trailer\n<<\n/Size ${newSize}\n/Prev ${startxref}\n/Root ${rootRef}\n`;
    if (infoRef) trailerStr += `/Info ${infoRef}\n`;
    if (idArr) trailerStr += `/ID ${idArr}\n`;
    trailerStr += `>>\nstartxref\n${xrefStart}\n%%EOF\n`;
    appended += trailerStr;

    // Compose final unsigned bytes
    const unsigned = Buffer.concat([Buffer.from(pdfBytes), Buffer.from(appended, 'latin1')]);

    // Locate /ByteRange placeholder + /Contents <0000...> in the appended region
    const haystack = unsigned.toString('latin1');
    const brIdx = haystack.indexOf(brPlaceholder, PDF_END);
    const contentsTagIdx = haystack.indexOf('/Contents <', PDF_END);
    if (brIdx < 0 || contentsTagIdx < 0) {
      return { ok: false, error: 'Failed to locate signature placeholders' };
    }
    const contentsHexStart = contentsTagIdx + '/Contents <'.length;
    const contentsHexEnd = contentsHexStart + SIG_PLACEHOLDER_SIZE;

    // ByteRange must INCLUDE the surrounding `<` and `>` brackets in the digest
    // per the Adobe / PAdES convention (only the hex value between them is excluded).
    // contentsHexStart points at the first hex byte (just after `<`), so:
    //   range1 = [0, contentsHexStart) covers everything up to AND including `<`
    //   range2 = [contentsHexEnd, EOF) covers `>` and everything after
    const range1Start = 0;
    const range1Len = contentsHexStart; // include the '<'
    const range2Start = contentsHexEnd; // include the '>'
    const range2Len = unsigned.length - range2Start;

    const newBR = `/ByteRange [${range1Start} ${range1Len} ${range2Start} ${range2Len}]`;
    // Replace into the buffer (must be same length — pad with spaces)
    const padded = newBR.padEnd(brPlaceholder.length, ' ');
    unsigned.write(padded, brIdx, 'latin1');

    // Hash the byte range with the chosen digest algorithm. Per
    // ISO/TS 32001:2022 §5.1.4 the same algorithm shall be used for
    // messageDigest and the digest of the signedAttrs.
    const cryptoMod = await import('crypto');
    const digestSpec = options.digestAlgorithm ?? 'SHA-256';
    // Digest-algorithm OIDs per ISO/TS 32001:2022 §5.1 (FIPS PUB 202 + NIST).
    // Hoisted from the SignerInfo build site so signing-certificate-v2 can
    // reuse them when the digest is something other than SHA-256.
    const digestOids: Record<NonNullable<typeof options.digestAlgorithm>, string> = {
      'SHA-256':  '2.16.840.1.101.3.4.2.1',
      'SHA-384':  '2.16.840.1.101.3.4.2.2',
      'SHA-512':  '2.16.840.1.101.3.4.2.3',
      'SHA3-256': '2.16.840.1.101.3.4.2.8',
      'SHA3-384': '2.16.840.1.101.3.4.2.9',
      'SHA3-512': '2.16.840.1.101.3.4.2.10',
      'SHAKE256': '2.16.840.1.101.3.4.2.18', // id-shake256 per RFC 8419 §2.3
    };
    // Map our spec name → Node hash name. SHAKE256 fixed-length 512 bits
    // per ISO/TS 32001 §5.1.4 NOTE (id-shake256 OID requires 64 bytes).
    const nodeHashName = (() => {
      switch (digestSpec) {
        case 'SHA-256':  return 'sha256';
        case 'SHA-384':  return 'sha384';
        case 'SHA-512':  return 'sha512';
        case 'SHA3-256': return 'sha3-256';
        case 'SHA3-384': return 'sha3-384';
        case 'SHA3-512': return 'sha3-512';
        case 'SHAKE256': return 'shake256';  // 512-bit output via xofLen
      }
    })();
    const hashFor = (data: Buffer | Uint8Array): Buffer => {
      if (digestSpec === 'SHAKE256') {
        // Node createHash('shake256') needs an outputLength of 64 bytes
        return cryptoMod.createHash('shake256', { outputLength: 64 } as any)
          .update(Buffer.from(data))
          .digest();
      }
      return cryptoMod.createHash(nodeHashName)
        .update(Buffer.from(data))
        .digest();
    };
    // Concatenate the byte range first since SHAKE doesn't support .update()
    // chaining with separate calls reliably across Node versions
    const byteRangeBuf = Buffer.concat([
      Buffer.from(unsigned.subarray(range1Start, range1Start + range1Len)),
      Buffer.from(unsigned.subarray(range2Start, range2Start + range2Len)),
    ]);
    const messageDigest = hashFor(byteRangeBuf);

    // Build signed attributes manually so the digest is exactly digest(byteRange)
    // per RFC 5652. Required attrs:
    //   contentType = id-data (1.2.840.113549.1.7.1)
    //   messageDigest = OCTET STRING messageDigest
    //   signingTime = UTCTime now
    const A = forge.asn1;
    const oidContentType = forge.pki.oids.contentType;
    const oidData = forge.pki.oids.data;
    const oidMessageDigest = forge.pki.oids.messageDigest;
    const oidSigningTime = forge.pki.oids.signingTime;

    const attr = (oid: string, valueAsn1: any) =>
      A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
        A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer(oid).getBytes()),
        A.create(A.Class.UNIVERSAL, A.Type.SET, true, [valueAsn1]),
      ]);

    const signedAttrs = [
      attr(oidContentType,
        A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer(oidData).getBytes())),
      attr(oidMessageDigest,
        A.create(A.Class.UNIVERSAL, A.Type.OCTETSTRING, false, messageDigest.toString('binary'))),
      attr(oidSigningTime,
        A.create(A.Class.UNIVERSAL, A.Type.UTCTIME, false, A.dateToUtcTime(new Date()))),
    ];

    // Per ETSI EN 319 142-1 §5.3, a PAdES-B-B signature MUST include a
    // signing-certificate-v2 signed attribute (RFC 5035 §3) bound to the
    // signing certificate. The cert-hash algorithm follows the signature
    // digest algorithm — RFC 5035 makes it optional with default id-sha256,
    // so we only emit hashAlgorithm when the digest is something other
    // than SHA-256.
    if (profile === 'pades') {
      const oidSigningCertV2 = '1.2.840.113549.1.9.16.2.47';
      const certDer = A.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
      const certHash = hashFor(Buffer.from(certDer, 'binary'));
      const essCertIdV2Children: any[] = [];
      if (digestSpec !== 'SHA-256') {
        // ESSCertIDv2 hashAlgorithm AlgorithmIdentifier
        const algId = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
          A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer(digestOids[digestSpec]).getBytes()),
        ]);
        essCertIdV2Children.push(algId);
      }
      essCertIdV2Children.push(
        A.create(A.Class.UNIVERSAL, A.Type.OCTETSTRING, false, certHash.toString('binary')),
      );
      // ESSCertIDv2 ::= SEQUENCE {
      //   hashAlgorithm AlgorithmIdentifier DEFAULT id-sha256,
      //   certHash Hash (OCTET STRING),
      //   issuerSerial IssuerSerial OPTIONAL
      // }
      const essCertIdV2 = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, essCertIdV2Children);
      // SigningCertificateV2 ::= SEQUENCE { certs SEQUENCE OF ESSCertIDv2 }
      const signingCertV2 = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
        A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [essCertIdV2]),
      ]);
      signedAttrs.push(attr(oidSigningCertV2, signingCertV2));
    }

    // adbe-revocationInfoArchival per §12.8.3.3.2 — bind CRLs/OCSPs to the
    // signature as a SIGNED attribute so they're protected by the digest.
    // Acrobat treats this as the signed equivalent of DSS for legacy PKCS#7
    // pipelines and as a complement to DSS for PAdES.
    if (options.revocationInfo && (options.revocationInfo.crls?.length || options.revocationInfo.ocsps?.length)) {
      const oidRevocationInfo = '1.2.840.113583.1.1.8';
      const decode = (der: Uint8Array): any =>
        A.fromDer(forge.util.createBuffer(Buffer.from(der).toString('binary')));
      const innerSeqs: any[] = [];
      if (options.revocationInfo.crls?.length) {
        // [0] EXPLICIT SEQUENCE OF CertificateList
        const crlSeq = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true,
          options.revocationInfo.crls.map(decode));
        innerSeqs.push(A.create(A.Class.CONTEXT_SPECIFIC, 0, true, [crlSeq]));
      }
      if (options.revocationInfo.ocsps?.length) {
        // [1] EXPLICIT SEQUENCE OF OCSPResponse
        const ocspSeq = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true,
          options.revocationInfo.ocsps.map(decode));
        innerSeqs.push(A.create(A.Class.CONTEXT_SPECIFIC, 1, true, [ocspSeq]));
      }
      const revocationInfoArchival = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, innerSeqs);
      signedAttrs.push(attr(oidRevocationInfo, revocationInfoArchival));
    }

    // Compute the digest of the DER of the SET OF signed attributes (with
    // the IMPLICIT context tag replaced by SET as required for the digest).
    const signedAttrsAsn1 = A.create(A.Class.UNIVERSAL, A.Type.SET, true, signedAttrs);
    const signedAttrsDer = A.toDer(signedAttrsAsn1).getBytes();
    const signedAttrsDigest = hashFor(Buffer.from(signedAttrsDer, 'binary'));

    // Sign the signedAttrs DER with the private key. Algorithm selection
    // per ISO/TS 32002:2022 §5.1: RSA (default), ECDSA, or EdDSA. We
    // detect the key type from the PKCS#12 bag and use Node's crypto
    // for everything except legacy RSA (where forge's PKCS#1 v1.5 is
    // already battle-tested).
    const detectKeyType = (): 'RSA' | 'ECDSA' | 'EdDSA' => {
      if (options.signatureAlgorithm) return options.signatureAlgorithm;
      // PKCS#12 keyBag types — pdf-lib's forge wraps with a specific shape
      const k: any = privateKey;
      if (k.n && k.e) return 'RSA';
      // ECDSA private keys via forge have a curve / d field
      if (k.curve || k.ecParameters) return 'ECDSA';
      // EdDSA: forge.pki.ed25519 keys have a publicKey/privateKey buffer pair
      if (k.privateKey instanceof Uint8Array || (k as any).type === 'ed25519') return 'EdDSA';
      return 'RSA';
    };
    const sigAlgo = detectKeyType();
    let signatureBytes: string;
    if (sigAlgo === 'RSA') {
      // forge md objects support the listed digests; for SHA-3 + SHAKE we
      // pass a pre-digested buffer via the alternate sign() form which
      // expects { digest, ... } shape only on RSASSA-PKCS1.
      const md = (() => {
        switch (digestSpec) {
          case 'SHA-256': return forge.md.sha256.create();
          case 'SHA-384': return forge.md.sha384.create();
          case 'SHA-512': return forge.md.sha512.create();
          // SHA-3 + SHAKE: use a manual md-shaped wrapper since forge's
          // sha3 is partial; we feed a pre-computed digest via Node.
          case 'SHA3-256':
          case 'SHA3-384':
          case 'SHA3-512':
          case 'SHAKE256': {
            const digestLen = signedAttrsDigest.length;
            return {
              algorithm: digestSpec.toLowerCase(),
              digestLength: digestLen,
              update: () => {},
              digest: () => ({
                getBytes: () => signedAttrsDigest.toString('binary'),
                bytes: () => signedAttrsDigest.toString('binary'),
              }),
            } as any;
          }
        }
      })();
      if (md.update) md.update(signedAttrsDer);
      if (options.externalPkcs11) {
        // Hardware-token signing: send the SHA-256 digest of the
        // signed-attrs to the PKCS#11 device and let the on-device
        // private key produce the RSASSA-PKCS1-v1_5 signature. The
        // private key never leaves the token.
        const pkcsAlg = digestSpec === 'SHA-384' ? 'sha384' : digestSpec === 'SHA-512' ? 'sha512' : 'sha256';
        const sigResult = await pkcs11SignDigest(
          options.externalPkcs11.modulePath,
          options.externalPkcs11.slotId,
          options.externalPkcs11.certHandle,
          options.externalPkcs11.pin,
          new Uint8Array(signedAttrsDigest),
          pkcsAlg as 'sha256' | 'sha384' | 'sha512',
        );
        if (!sigResult.ok || !sigResult.signature) {
          throw new Error(`PKCS#11 sign failed: ${sigResult.error ?? 'unknown error'}`);
        }
        signatureBytes = Buffer.from(sigResult.signature).toString('binary');
      } else {
        signatureBytes = (privateKey as any).sign(md, 'RSASSA-PKCS1-V1_5');
      }
    } else if (sigAlgo === 'ECDSA') {
      // ECDSA via Node crypto — sign the pre-computed digest. We use
      // createSign with the matching hash so the resulting DER is the
      // RFC 5753 ECDSA-Sig-Value (SEQUENCE { r, s }).
      const k: any = privateKey;
      const pemKey = forge.pki.privateKeyToPem ? forge.pki.privateKeyToPem(k) : null;
      if (!pemKey) throw new Error('ECDSA signing requires a PEM-exportable PKCS#8 key');
      const signer = cryptoMod.createSign(nodeHashName);
      signer.update(byteRangeBuf); // not actually used; we rebuild below
      // Use the asynchronous sign with the pre-computed digest path
      // via cryptoMod.sign(undefined, digest, key) when the key is
      // EC. This emits a DER ECDSA-Sig-Value matching ISO/TS 32002 §5.1.4.
      const sigBuf = (cryptoMod as any).sign(nodeHashName, Buffer.from(signedAttrsDer, 'binary'), pemKey);
      signatureBytes = sigBuf.toString('binary');
    } else {
      // EdDSA: Ed25519 signs raw message (no separate hash); Ed448 likewise
      // but with SHAKE256 internal pre-hash per RFC 8032. Both use Node's
      // crypto.sign(null, message, key).
      const k: any = privateKey;
      const pemKey = forge.pki.privateKeyToPem ? forge.pki.privateKeyToPem(k) : null;
      if (!pemKey) throw new Error('EdDSA signing requires a PEM-exportable PKCS#8 key');
      const sigBuf = (cryptoMod as any).sign(null, Buffer.from(signedAttrsDer, 'binary'), pemKey);
      signatureBytes = sigBuf.toString('binary');
    }

    // Build the IMPLICIT [0] tagged variant for inclusion in signerInfo
    const signedAttrsImplicit = A.create(A.Class.CONTEXT_SPECIFIC, 0, true, signedAttrs);

    // PAdES-B-T (ETSI EN 319 142-1 §5.4): if a TSA URL is provided, fetch a
    // TimeStampToken over the signature value and embed as an UNSIGNED
    // attribute on the SignerInfo. The unsigned attrs go in [1] IMPLICIT
    // SET OF Attribute. id-aa-timeStampToken OID is 1.2.840.113549.1.9.16.2.14.
    let unsignedAttrsImplicit: any = null;
    if (options.tsaUrl && profile === 'pades') {
      const { fetchTimeStampToken } = await import('@anyeditor/core');
      // The token covers the SHA-256 hash of the signature value.
      const tstDigest = cryptoMod.createHash('sha256')
        .update(Buffer.from(signatureBytes, 'binary'))
        .digest();
      const token = await fetchTimeStampToken(forge, tstDigest, {
        tsaUrl: options.tsaUrl,
        hashAlgorithm: 'sha256',
        certReq: true,
      });
      // Parse the token DER back to ASN.1 so we can embed it inline
      const tokenAsn1 = A.fromDer(forge.util.createBuffer(Buffer.from(token.derBytes).toString('binary')));
      const oidTimeStampToken = '1.2.840.113549.1.9.16.2.14';
      const tstAttr = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
        A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer(oidTimeStampToken).getBytes()),
        A.create(A.Class.UNIVERSAL, A.Type.SET, true, [tokenAsn1]),
      ]);
      unsignedAttrsImplicit = A.create(A.Class.CONTEXT_SPECIFIC, 1, true, [tstAttr]);
    }

    // Build SignerInfo
    const issuerAttrs = (cert as any).issuer.attributes;
    const issuerAsn1 = forge.pki.distinguishedNameToAsn1({ attributes: issuerAttrs });
    const serialBytes = forge.util.hexToBytes((cert as any).serialNumber);
    const digestOid = digestOids[digestSpec];
    // Signature-algorithm OIDs per ISO/TS 32002:2022 §5.1.
    //   RSA  : rsaEncryption (PKCS#1 v1.5) — 1.2.840.113549.1.1.1
    //   ECDSA: id-ecPublicKey               — 1.2.840.10045.2.1 (ECDSA-Sig-Value)
    //   EdDSA: id-Ed25519                   — 1.3.101.112
    //          id-Ed448                     — 1.3.101.113
    const sigAlgoOid = (() => {
      if (sigAlgo === 'RSA') return '1.2.840.113549.1.1.1';
      if (sigAlgo === 'ECDSA') return '1.2.840.10045.4.3.2'; // ecdsa-with-SHA256 placeholder; ISO/TS 32002 lets the digest OID be implicit
      // EdDSA: pick by curve. We default to Ed25519 since Ed448 requires SHAKE256.
      return '1.3.101.112'; // id-Ed25519
    })();
    const sigAlgoChildren: any[] = [
      A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer(sigAlgoOid).getBytes()),
    ];
    // RSA includes a NULL parameters; ECDSA and EdDSA omit parameters per
    // RFC 5480 + RFC 8419 (absent rather than NULL).
    if (sigAlgo === 'RSA') {
      sigAlgoChildren.push(A.create(A.Class.UNIVERSAL, A.Type.NULL, false, ''));
    }
    const signerInfoChildren: any[] = [
      // version Integer (1)
      A.create(A.Class.UNIVERSAL, A.Type.INTEGER, false, '\x01'),
      // SignerIdentifier (issuerAndSerialNumber)
      A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
        issuerAsn1,
        A.create(A.Class.UNIVERSAL, A.Type.INTEGER, false, serialBytes),
      ]),
      // digestAlgorithm
      A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
        A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer(digestOid).getBytes()),
      ]),
      // signedAttrs [0] IMPLICIT
      signedAttrsImplicit,
      // digestEncryptionAlgorithm (RSA / ECDSA / EdDSA per ISO/TS 32002)
      A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, sigAlgoChildren),
      // encryptedDigest (the actual signature bytes)
      A.create(A.Class.UNIVERSAL, A.Type.OCTETSTRING, false, signatureBytes),
    ];
    if (unsignedAttrsImplicit) {
      signerInfoChildren.push(unsignedAttrsImplicit);
    }
    const signerInfo = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, signerInfoChildren);

    // Build SignedData
    const certAsn1 = forge.pki.certificateToAsn1(cert);
    const signedData = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
      // version (1)
      A.create(A.Class.UNIVERSAL, A.Type.INTEGER, false, '\x01'),
      // digestAlgorithms SET OF
      A.create(A.Class.UNIVERSAL, A.Type.SET, true, [
        A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
          A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer(digestOid).getBytes()),
        ]),
      ]),
      // encapContentInfo - detached so no eContent
      A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
        A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer(oidData).getBytes()),
      ]),
      // certificates [0] IMPLICIT
      A.create(A.Class.CONTEXT_SPECIFIC, 0, true, [certAsn1]),
      // signerInfos SET OF
      A.create(A.Class.UNIVERSAL, A.Type.SET, true, [signerInfo]),
    ]);

    // ContentInfo wrapper around SignedData
    const oidSignedData = '1.2.840.113549.1.7.2';
    const contentInfo = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
      A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer(oidSignedData).getBytes()),
      A.create(A.Class.CONTEXT_SPECIFIC, 0, true, [signedData]),
    ]);

    const der = A.toDer(contentInfo).getBytes();
    const sigHex = Buffer.from(der, 'binary').toString('hex').toUpperCase();
    if (sigHex.length > SIG_PLACEHOLDER_SIZE) {
      return { ok: false, error: `Signature too large (${sigHex.length} > ${SIG_PLACEHOLDER_SIZE})` };
    }
    const sigPadded = sigHex.padEnd(SIG_PLACEHOLDER_SIZE, '0');
    unsigned.write(sigPadded, contentsHexStart, 'latin1');

    return { ok: true, signedBytes: new Uint8Array(unsigned) };
  } catch (e: any) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('app:checkConformance', async (_event, pdfBytes: Uint8Array) => {
  const { PDFDocumentModel } = await import('@anyeditor/core');
  const { ConformanceChecker } = await import('@anyeditor/core');
  const model = new PDFDocumentModel();
  try {
    await model.load(new Uint8Array(pdfBytes));
    model.getInfo();
    model.getDocument().getPages();
  } catch (e: any) {
    return {
      claimed: { pdfa: null, pdfaConformance: null, pdfua: null },
      pdfa: [], pdfua: [], wtpdf: [], security: [],
      pdfaSummary: 'not-claimed', pdfuaSummary: 'not-claimed',
      wtpdfSummary: 'not-claimed', securitySummary: 'not-claimed',
      error: `Cannot load PDF: ${e.message}`,
    };
  }
  const checker = new ConformanceChecker(model);
  return checker.check();
});

ipcMain.handle('app:getSecurityInfo', async (_event, pdfBytes: Uint8Array) => {
  const text = Buffer.from(pdfBytes).toString('latin1');
  const encryptMatch = text.match(/\/Encrypt\s+(\d+)\s+(\d+)\s+R/);
  if (!encryptMatch) {
    return {
      encrypted: false,
      permissions: {
        printing: true, modifying: true, copying: true, annotating: true,
        fillingForms: true, contentAccessibility: true, documentAssembly: true, highQualityPrint: true,
      },
    };
  }
  const objNum = parseInt(encryptMatch[1]);
  const objGen = parseInt(encryptMatch[2]);
  const objRegex = new RegExp(`${objNum}\\s+${objGen}\\s+obj\\s*<<([\\s\\S]*?)>>\\s*endobj`);
  const objMatch = text.match(objRegex);
  const body = objMatch?.[1] ?? '';
  const get = (k: string) => {
    const m = body.match(new RegExp(`/${k}\\s+(\\S+)`));
    return m ? m[1] : null;
  };
  const v = get('V');
  const r = get('R');
  const cf = get('CF');
  const algorithm = (() => {
    if (cf && /\/AESV4/.test(body)) return 'AES-256-GCM (AESV4, ISO/TS 32003)';
    if (cf && /\/AESV3/.test(body)) return 'AES-256-CBC (AESV3, PDF 2.0)';
    if (v === '5' || v === '6') return 'AES-256';
    if (v === '4') return 'AES-128';
    if (v === '2' || v === '3') return 'RC4-128';
    return 'RC4-40';
  })();
  const keyLength = v === '1' ? 40 : v === '2' || v === '3' || v === '4' ? 128 : 256;
  const pStr = get('P');
  const p = pStr ? parseInt(pStr) : -4;
  const bit = (n: number) => ((p >> n) & 1) === 1;
  const positive = p >= 0;
  return {
    encrypted: true,
    algorithm,
    keyLength,
    version: v,
    revision: r,
    permissions: {
      printing: positive ? bit(3) && bit(12) : true,
      modifying: positive ? bit(4) : true,
      copying: positive ? bit(5) : true,
      annotating: positive ? bit(6) : true,
      fillingForms: positive ? bit(9) : true,
      contentAccessibility: positive ? bit(10) : true,
      documentAssembly: positive ? bit(11) : true,
      highQualityPrint: positive ? bit(12) : true,
    },
  };
});

ipcMain.handle('app:openExternal', async (_event, url: string) => {
  // Restrict to http(s) and mailto for safety
  if (!/^(https?|mailto):/i.test(url)) return;
  await shell.openExternal(url);
});

/**
 * Open a PDF attachment with the OS default application. We write the
 * bytes to a temp file (preserving the original filename so the OS picks
 * a sensible app via extension) and shell out via shell.openPath.
 * Returns the temp path on success, or an error message string.
 */
ipcMain.handle('app:openAttachment', async (_event, fileName: string, data: Uint8Array) => {
  const os = await import('os');
  // Sanitize: strip path separators from the filename, fall back to "attachment".
  const safeName = (fileName || 'attachment').replace(/[\\/]/g, '_') || 'attachment';
  const dir = path.join(os.tmpdir(), `pdfeditor-attach-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, safeName);
  fs.writeFileSync(target, Buffer.from(data));
  const err = await shell.openPath(target);
  if (err) return { ok: false, path: target, error: err };
  return { ok: true, path: target };
});

/**
 * PAdES-B-LT (long term): augment a signed PDF by adding a /DSS dictionary
 * to the catalog with the validation data (cert chain + OCSP responses + CRLs)
 * needed to verify the signature even after the original CAs and OCSP
 * responders are gone.
 *
 * Per ETSI EN 319 142-1 §5.5 and ISO 32000-2 §12.8.4.3.
 */
ipcMain.handle('app:upgradeToLTV', async (
  _event,
  pdfBytes: Uint8Array,
): Promise<{ ok: boolean; error?: string; upgradedBytes?: Uint8Array; sigCount?: number; certCount?: number; ocspCount?: number; crlCount?: number }> => {
  const forge = await import('node-forge');
  const cryptoMod = await import('crypto');
  try {
    // 1. Walk the file for every signature dict + extract its certs.
    const sigs = extractSignatures(pdfBytes);
    if (sigs.length === 0) {
      return { ok: false, error: 'No signatures found in the PDF' };
    }

    const allCerts = new Map<string, Buffer>(); // SHA-1 hex of cert DER → cert DER bytes
    const ocspResponses: Buffer[] = [];
    const crls: Buffer[] = [];
    const vriEntries: Array<{ vriKey: string; certHashes: string[]; ocspIndices: number[]; crlIndices: number[] }> = [];

    for (const s of sigs) {
      // Parse PKCS#7 to get the signer cert chain
      const buf = forge.util.createBuffer();
      for (const b of s.signatureBytes) buf.putByte(b);
      const asn1 = forge.asn1.fromDer(buf);
      const p7 = forge.pkcs7.messageFromAsn1(asn1) as any;
      const certs: any[] = p7.certificates ?? [];

      // VRI key per §12.8.4.4: base-16 uppercase SHA-1 of the signature /Contents
      const vriKey = cryptoMod.createHash('sha1').update(Buffer.from(s.signatureBytes)).digest('hex').toUpperCase();
      const vriCertHashes: string[] = [];
      const vriOcsp: number[] = [];
      const vriCrl: number[] = [];

      for (const c of certs) {
        const certDer = Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(c)).getBytes(), 'binary');
        const certHash = cryptoMod.createHash('sha1').update(certDer).digest('hex').toUpperCase();
        if (!allCerts.has(certHash)) allCerts.set(certHash, certDer);
        vriCertHashes.push(certHash);
      }

      // For each leaf cert (i.e. signer cert, conventionally first), fetch
      // OCSP and CRL using the AIA / CRL Distribution Points extensions.
      const leaf = certs[0];
      const issuer = certs[1] ?? null;
      if (leaf) {
        try {
          const leafPem = forge.pki.certificateToPem(leaf);
          const issuerPem = issuer ? forge.pki.certificateToPem(issuer) : null;
          // OCSP
          if (issuerPem) {
            const ocspDer = await fetchOcspDer(forge, leafPem, issuerPem, cryptoMod);
            if (ocspDer) {
              vriOcsp.push(ocspResponses.length);
              ocspResponses.push(ocspDer);
            }
          }
          // CRL
          const crlDer = await fetchCrlDer(forge, leafPem);
          if (crlDer) {
            vriCrl.push(crls.length);
            crls.push(crlDer);
          }
        } catch (e) {
          // Best-effort — leaf might be self-signed or AIA missing
          console.warn(`[upgradeToLTV] revocation fetch failed for sig ${s.fieldName}: ${(e as Error).message}`);
        }
      }

      vriEntries.push({ vriKey, certHashes: vriCertHashes, ocspIndices: vriOcsp, crlIndices: vriCrl });
    }

    // 2. Append an incremental update with the DSS objects.
    const upgraded = appendDssIncrementalUpdate({
      pdfBytes,
      certs: [...allCerts.values()],
      certHashes: [...allCerts.keys()],
      ocspResponses,
      crls,
      vriEntries,
    });

    return {
      ok: true,
      upgradedBytes: upgraded,
      sigCount: sigs.length,
      certCount: allCerts.size,
      ocspCount: ocspResponses.length,
      crlCount: crls.length,
    };
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  }
});

/**
 * PAdES-B-LTA (long term with archive): add a Document Timestamp signature
 * to a signed (and ideally LT-upgraded) PDF. The DTS uses /Type /DocTimeStamp
 * and /SubFilter /ETSI.RFC3161; its /Contents is an RFC 3161 TimeStampToken
 * over the byte range of the document.
 *
 * Per ETSI EN 319 142-1 §5.6 and ISO 32000-2 §12.8.5.
 */
ipcMain.handle('app:addDocumentTimestamp', async (
  _event,
  pdfBytes: Uint8Array,
  options: { tsaUrl: string; hashAlgorithm?: 'sha256' | 'sha384' | 'sha512' } = { tsaUrl: '' },
): Promise<{ ok: boolean; signedBytes?: Uint8Array; error?: string }> => {
  if (!options.tsaUrl) {
    return { ok: false, error: 'TSA URL required for Document Timestamp' };
  }
  const forge = await import('node-forge');
  const cryptoMod = await import('crypto');

  try {
    // The DTS structure is essentially a regular signature with these differences:
    //   - /Type /DocTimeStamp instead of /Type /Sig
    //   - /SubFilter /ETSI.RFC3161
    //   - /Contents is the raw TimeStampToken DER (not a wrapper PKCS#7)
    //   - No /Reason / /Location / /Name / /M (timestamp is the date)
    //   - No SigFlags update, no AcroForm /Fields entry — DTSes can be standalone
    //     widget-less signatures, but Acrobat-friendliness needs a Sig field.
    //
    // For maximum compatibility we DO add a Sig field and AcroForm entry just
    // like the regular signature path. Acrobat's signature panel lists DTSes
    // alongside regular signatures.

    const SIG_PLACEHOLDER_SIZE = 16384;
    const PDF_END = pdfBytes.length;

    // Same trailer parsing as signPdf
    const tail = Buffer.from(pdfBytes).subarray(Math.max(0, pdfBytes.length - 16384)).toString('latin1');
    const startxrefMatches = [...tail.matchAll(/startxref\s+(\d+)/g)];
    if (startxrefMatches.length === 0) {
      return { ok: false, error: 'Could not parse PDF trailer for DTS' };
    }
    const lastStartxref = startxrefMatches[startxrefMatches.length - 1];
    const startxref = parseInt(lastStartxref[1]);
    const lastTrailerIdx = tail.lastIndexOf('trailer', lastStartxref.index ?? tail.length);
    const trailerSlice = lastTrailerIdx >= 0 ? tail.slice(lastTrailerIdx) : tail;
    const sizeMatch = trailerSlice.match(/\/Size\s+(\d+)/);
    const rootMatch = trailerSlice.match(/\/Root\s+(\d+\s+\d+\s+R)/);
    const infoMatch = trailerSlice.match(/\/Info\s+(\d+\s+\d+\s+R)/);
    const idMatch = trailerSlice.match(/\/ID\s*(\[[^\]]*\])/);
    if (!sizeMatch || !rootMatch) {
      return { ok: false, error: 'Could not parse PDF trailer for DTS' };
    }
    const size = parseInt(sizeMatch[1]);
    const rootRef = rootMatch[1];

    const acroFormNum = size;
    const sigFieldNum = size + 1;
    const sigDictNum = size + 2;
    const sigPlaceholder = '0'.repeat(SIG_PLACEHOLDER_SIZE);
    const brPlaceholder = '/ByteRange [0000000000 0000000000 0000000000 0000000000]';

    // §12.8.2.3 Identity transform — DTS asserts no document content was
    // signed beyond the byte range; the timestamp itself is the signed
    // assertion, and the Identity transform makes that explicit so DocMDP
    // evaluators ignore the DTS update (§12.8.5).
    const dtsDate = (() => {
      const d = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      return `D:${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
    })();
    const identityRefLine =
      `/Reference [<< /Type /SigRef /TransformMethod /Identity /DigestMethod /SHA256 >>]\n`;
    const dtsPropBuildLine =
      `/Prop_Build << ` +
        `/Filter << /Name /Adobe.PPKLite /R 100 /Date (${dtsDate}) >> ` +
        `/PubSec << /Date (${dtsDate}) /NonEFontNoWarn true >> ` +
        `/App << /Name /PDFEditor /R 0x10000 /TrustedMode true >> ` +
      `>>\n`;

    const sigDictBody =
      `${sigDictNum} 0 obj\n<<\n` +
      `/Type /DocTimeStamp\n/Filter /Adobe.PPKLite\n/SubFilter /ETSI.RFC3161\n` +
      `/V 0\n` +
      identityRefLine +
      dtsPropBuildLine +
      `${brPlaceholder}\n` +
      `/Contents <${sigPlaceholder}>\n` +
      `>>\nendobj\n`;

    const sigFieldBody =
      `${sigFieldNum} 0 obj\n<<\n` +
      `/FT /Sig\n/Type /Annot\n/Subtype /Widget\n/F 132\n` +
      `/T (Timestamp${Date.now()})\n` +
      `/V ${sigDictNum} 0 R\n` +
      `/Rect [0 0 0 0]\n` +
      `>>\nendobj\n`;

    // Find catalog and existing AcroForm (DTS may be added on top of an
    // existing signature, so we MUST merge AcroForm /Fields).
    const rootParts = rootRef.split(/\s+/);
    const rootRefNum = parseInt(rootParts[0]);
    const rootRefGen = parseInt(rootParts[1] ?? '0');
    const fullText = Buffer.from(pdfBytes).toString('latin1');
    const rootObjMatch = fullText.match(new RegExp(`${rootRefNum}\\s+${rootRefGen}\\s+obj\\s*([\\s\\S]*?)\\s*endobj`));

    let existingAcroFormRef: { num: number; gen: number } | null = null;
    if (rootObjMatch) {
      const refMatch = rootObjMatch[1].match(/\/AcroForm\s+(\d+)\s+(\d+)\s+R/);
      if (refMatch) existingAcroFormRef = { num: parseInt(refMatch[1]), gen: parseInt(refMatch[2]) };
    }

    let acroFormBody: string;
    let finalAcroFormNum: number;
    let finalAcroFormGen: number;
    if (existingAcroFormRef) {
      const af = existingAcroFormRef;
      const afMatch = fullText.match(new RegExp(`${af.num}\\s+${af.gen}\\s+obj\\s*<<([\\s\\S]*?)>>\\s*endobj`));
      if (!afMatch) {
        return { ok: false, error: 'Could not locate existing /AcroForm body for DTS' };
      }
      const afInner = afMatch[1];
      const fieldsMatch = afInner.match(/\/Fields\s*\[([\s\S]*?)\]/);
      const sigFlagsMatch = afInner.match(/\/SigFlags\s+(\d+)/);
      const existingFields = fieldsMatch ? fieldsMatch[1].trim() : '';
      const newFields = existingFields ? `${existingFields} ${sigFieldNum} 0 R` : `${sigFieldNum} 0 R`;
      const newSigFlags = Math.max(parseInt(sigFlagsMatch?.[1] ?? '0'), 3);
      const preserved = afInner
        .replace(/\/Fields\s*\[[\s\S]*?\]/, '')
        .replace(/\/Fields\s+\d+\s+\d+\s+R/, '')
        .replace(/\/SigFlags\s+\d+/, '')
        .trim();
      acroFormBody =
        `${af.num} ${af.gen} obj\n<<\n` +
        (preserved ? `${preserved}\n` : '') +
        `/SigFlags ${newSigFlags}\n/Fields [${newFields}]\n>>\nendobj\n`;
      finalAcroFormNum = af.num;
      finalAcroFormGen = af.gen;
    } else {
      acroFormBody = `${acroFormNum} 0 obj\n<<\n/SigFlags 3\n/Fields [${sigFieldNum} 0 R]\n>>\nendobj\n`;
      finalAcroFormNum = acroFormNum;
      finalAcroFormGen = 0;
    }

    let catalogReplacement = '';
    if (rootObjMatch && !existingAcroFormRef) {
      const inner = rootObjMatch[1];
      const newInner = inner.replace(/>>\s*$/, `/AcroForm ${finalAcroFormNum} 0 R\n>>`);
      catalogReplacement = `${rootRefNum} ${rootRefGen} obj\n${newInner}\nendobj\n`;
    }

    // Compose appended body
    const eolPad = pdfBytes[pdfBytes.length - 1] === 0x0a ? '' : '\n';
    let appended = eolPad;
    const offsets: Record<string, number> = {};
    const refsWritten: Array<{ num: number; gen: number }> = [];

    offsets[`${finalAcroFormNum}.${finalAcroFormGen}`] = PDF_END + appended.length;
    appended += acroFormBody;
    refsWritten.push({ num: finalAcroFormNum, gen: finalAcroFormGen });

    offsets[`${sigFieldNum}.0`] = PDF_END + appended.length;
    appended += sigFieldBody;
    refsWritten.push({ num: sigFieldNum, gen: 0 });

    offsets[`${sigDictNum}.0`] = PDF_END + appended.length;
    appended += sigDictBody;
    refsWritten.push({ num: sigDictNum, gen: 0 });

    if (catalogReplacement) {
      offsets[`${rootRefNum}.${rootRefGen}`] = PDF_END + appended.length;
      appended += catalogReplacement;
      refsWritten.push({ num: rootRefNum, gen: rootRefGen });
    }

    const maxRef = refsWritten.reduce((m, r) => Math.max(m, r.num), 0);
    const newSize = Math.max(size, maxRef + 1);
    let xrefBody = 'xref\n0 1\n0000000000 65535 f \n';
    const sortedRefs = [...refsWritten].sort((a, b) => a.num - b.num);
    let i = 0;
    while (i < sortedRefs.length) {
      let j = i;
      while (j + 1 < sortedRefs.length && sortedRefs[j + 1].num === sortedRefs[j].num + 1) j++;
      xrefBody += `${sortedRefs[i].num} ${j - i + 1}\n`;
      for (let k = i; k <= j; k++) {
        const r = sortedRefs[k];
        const off = offsets[`${r.num}.${r.gen}`];
        xrefBody += `${String(off).padStart(10, '0')} ${String(r.gen).padStart(5, '0')} n \n`;
      }
      i = j + 1;
    }
    const xrefStart = PDF_END + appended.length;
    appended += xrefBody;
    let trailerStr = `trailer\n<<\n/Size ${newSize}\n/Prev ${startxref}\n/Root ${rootRef}\n`;
    if (infoMatch) trailerStr += `/Info ${infoMatch[1]}\n`;
    if (idMatch) trailerStr += `/ID ${idMatch[1]}\n`;
    trailerStr += `>>\nstartxref\n${xrefStart}\n%%EOF\n`;
    appended += trailerStr;

    const unsigned = Buffer.concat([Buffer.from(pdfBytes), Buffer.from(appended, 'latin1')]);
    const haystack = unsigned.toString('latin1');
    const brIdx = haystack.indexOf(brPlaceholder, PDF_END);
    const contentsTagIdx = haystack.indexOf('/Contents <', PDF_END);
    if (brIdx < 0 || contentsTagIdx < 0) {
      return { ok: false, error: 'Failed to locate DTS placeholders' };
    }
    const contentsHexStart = contentsTagIdx + '/Contents <'.length;
    const contentsHexEnd = contentsHexStart + SIG_PLACEHOLDER_SIZE;
    const range1Len = contentsHexStart;
    const range2Start = contentsHexEnd;
    const range2Len = unsigned.length - range2Start;
    const newBR = `/ByteRange [0 ${range1Len} ${range2Start} ${range2Len}]`;
    unsigned.write(newBR.padEnd(brPlaceholder.length, ' '), brIdx, 'latin1');

    // Hash the byte range and request a TimeStampToken
    const hashAlg = options.hashAlgorithm ?? 'sha256';
    const digest = cryptoMod.createHash(hashAlg)
      .update(unsigned.subarray(0, range1Len))
      .update(unsigned.subarray(range2Start, range2Start + range2Len))
      .digest();

    const { fetchTimeStampToken } = await import('@anyeditor/core');
    const token = await fetchTimeStampToken(forge, digest, {
      tsaUrl: options.tsaUrl,
      hashAlgorithm: hashAlg,
      certReq: true,
    });

    const sigHex = Buffer.from(token.derBytes).toString('hex').toUpperCase();
    if (sigHex.length > SIG_PLACEHOLDER_SIZE) {
      return { ok: false, error: `TimeStampToken too large (${sigHex.length} > ${SIG_PLACEHOLDER_SIZE})` };
    }
    unsigned.write(sigHex.padEnd(SIG_PLACEHOLDER_SIZE, '0'), contentsHexStart, 'latin1');

    return { ok: true, signedBytes: new Uint8Array(unsigned) };
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  }
});

// ---------------------------------------------------------------------------
//  DSS helpers (used by app:upgradeToLTV)
// ---------------------------------------------------------------------------

async function fetchOcspDer(
  forge: any,
  leafPem: string,
  issuerPem: string,
  cryptoMod: typeof import('crypto'),
): Promise<Buffer | null> {
  try {
    const leaf = forge.pki.certificateFromPem(leafPem);
    const issuer = forge.pki.certificateFromPem(issuerPem);
    const ext: any = leaf.extensions?.find((e: any) => e.id === '1.3.6.1.5.5.7.1.1');
    if (!ext) return null;
    const ocspUrl = ext.accessDescriptions?.find((ad: any) => ad.accessMethod === '1.3.6.1.5.5.7.48.1')?.accessLocation?.value;
    if (!ocspUrl || typeof ocspUrl !== 'string') return null;

    // Build OCSP req using the same hash discipline as the verifier (correct
    // issuerNameHash + issuerKeyHash from cert TBS at fixed positions).
    const A = forge.asn1;
    const issuerDerStr = forge.pki.pemToDer(issuerPem).getBytes();
    const issuerCertAsn1 = A.fromDer(issuerDerStr);
    const issuerTbs = issuerCertAsn1.value[0];
    const tbsChildren = issuerTbs.value;
    const hasVersion = tbsChildren[0]?.tagClass === A.Class.CONTEXT_SPECIFIC && tbsChildren[0]?.type === 0;
    const subjectIdx = hasVersion ? 5 : 4;
    const spkiIdx = hasVersion ? 6 : 5;
    const subjectNameAsn1 = tbsChildren[subjectIdx];
    const spkiAsn1 = tbsChildren[spkiIdx];
    const subjectPublicKeyBitString = spkiAsn1.value[1];
    let bitStringBytes: string = subjectPublicKeyBitString.value;
    if (typeof bitStringBytes === 'string' && bitStringBytes.length > 0) {
      bitStringBytes = bitStringBytes.slice(1);
    }
    const sha1 = forge.md.sha1.create();
    sha1.update(A.toDer(subjectNameAsn1).getBytes());
    const issuerNameHash = sha1.digest().getBytes();
    const sha1k = forge.md.sha1.create();
    sha1k.update(bitStringBytes);
    const issuerKeyHash = sha1k.digest().getBytes();
    const serialBytes = forge.util.hexToBytes(leaf.serialNumber);

    const certID = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
      A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
        A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer('1.3.14.3.2.26').getBytes()),
        A.create(A.Class.UNIVERSAL, A.Type.NULL, false, ''),
      ]),
      A.create(A.Class.UNIVERSAL, A.Type.OCTETSTRING, false, issuerNameHash),
      A.create(A.Class.UNIVERSAL, A.Type.OCTETSTRING, false, issuerKeyHash),
      A.create(A.Class.UNIVERSAL, A.Type.INTEGER, false, serialBytes),
    ]);
    const request = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
      A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [certID]),
    ]);
    const tbsRequest = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
      A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [request]),
    ]);
    const ocspReq = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [tbsRequest]);
    const reqDer = A.toDer(ocspReq).getBytes();

    const fetchFn: any = (globalThis as any).fetch;
    if (!fetchFn) return null;
    const resp = await fetchFn(ocspUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/ocsp-request' },
      body: Buffer.from(reqDer, 'binary'),
    });
    if (!resp.ok) return null;
    return Buffer.from(await resp.arrayBuffer());
  } catch {
    return null;
  }
}

async function fetchCrlDer(forge: any, leafPem: string): Promise<Buffer | null> {
  try {
    const leaf = forge.pki.certificateFromPem(leafPem);
    const cdp: any = leaf.extensions?.find((e: any) => e.id === '2.5.29.31');
    if (!cdp) return null;
    let crlUrl: string | null = null;
    const visit = (node: any) => {
      if (!node) return;
      if (typeof node === 'string' && /^https?:\/\//.test(node)) crlUrl ??= node;
      else if (Array.isArray(node)) node.forEach(visit);
      else if (typeof node === 'object') Object.values(node).forEach(visit);
    };
    visit(cdp);
    if (!crlUrl) return null;
    const fetchFn: any = (globalThis as any).fetch;
    if (!fetchFn) return null;
    const resp = await fetchFn(crlUrl);
    if (!resp.ok) return null;
    return Buffer.from(await resp.arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * Build and append an incremental update with /DSS in the catalog. Each cert,
 * OCSP response, and CRL is emitted as its own indirect stream object.
 */
function appendDssIncrementalUpdate(args: {
  pdfBytes: Uint8Array;
  certs: Buffer[];
  certHashes: string[];
  ocspResponses: Buffer[];
  crls: Buffer[];
  vriEntries: Array<{ vriKey: string; certHashes: string[]; ocspIndices: number[]; crlIndices: number[] }>;
}): Uint8Array {
  const PDF_END = args.pdfBytes.length;
  const fullText = Buffer.from(args.pdfBytes).toString('latin1');

  // Trailer parse
  const tail = fullText.slice(Math.max(0, fullText.length - 16384));
  const startxrefMatches = [...tail.matchAll(/startxref\s+(\d+)/g)];
  const lastStartxref = startxrefMatches[startxrefMatches.length - 1];
  const startxref = parseInt(lastStartxref[1]);
  const lastTrailerIdx = tail.lastIndexOf('trailer', lastStartxref.index ?? tail.length);
  const trailerSlice = lastTrailerIdx >= 0 ? tail.slice(lastTrailerIdx) : tail;
  const sizeMatch = trailerSlice.match(/\/Size\s+(\d+)/);
  const rootMatch = trailerSlice.match(/\/Root\s+(\d+\s+\d+\s+R)/);
  const infoMatch = trailerSlice.match(/\/Info\s+(\d+\s+\d+\s+R)/);
  const idMatch = trailerSlice.match(/\/ID\s*(\[[^\]]*\])/);
  if (!sizeMatch || !rootMatch) throw new Error('Could not parse PDF trailer for DSS upgrade');
  const size = parseInt(sizeMatch[1]);
  const rootRef = rootMatch[1];
  const rootParts = rootRef.split(/\s+/);
  const rootRefNum = parseInt(rootParts[0]);
  const rootRefGen = parseInt(rootParts[1] ?? '0');

  // Allocate object numbers
  let nextNum = size;
  const certNums: number[] = [];
  for (let i = 0; i < args.certs.length; i++) certNums.push(nextNum++);
  const ocspNums: number[] = [];
  for (let i = 0; i < args.ocspResponses.length; i++) ocspNums.push(nextNum++);
  const crlNums: number[] = [];
  for (let i = 0; i < args.crls.length; i++) crlNums.push(nextNum++);
  const vriNums: number[] = [];
  for (let i = 0; i < args.vriEntries.length; i++) vriNums.push(nextNum++);
  const vriDictNum = nextNum++;
  const dssNum = nextNum++;
  const newCatalogNum = rootRefNum;
  const newSize = nextNum;

  const eolPad = args.pdfBytes[args.pdfBytes.length - 1] === 0x0a ? '' : '\n';
  let appended = eolPad;
  const offsets: Record<string, number> = {};
  const refsWritten: Array<{ num: number; gen: number }> = [];

  // Helper to append a stream object whose body is binary bytes
  const appendStreamObj = (num: number, body: Buffer): void => {
    offsets[`${num}.0`] = PDF_END + appended.length;
    refsWritten.push({ num, gen: 0 });
    const header = `${num} 0 obj\n<< /Length ${body.length} >>\nstream\n`;
    const trailer = `\nendstream\nendobj\n`;
    appended += header;
    // Track raw position in bytes accumulator separately (since appended is a string we accumulate separately)
    // To keep it simple, convert Buffer to latin1 string preserving bytes.
    appended += body.toString('latin1');
    appended += trailer;
  };

  for (let i = 0; i < args.certs.length; i++) appendStreamObj(certNums[i], args.certs[i]);
  for (let i = 0; i < args.ocspResponses.length; i++) appendStreamObj(ocspNums[i], args.ocspResponses[i]);
  for (let i = 0; i < args.crls.length; i++) appendStreamObj(crlNums[i], args.crls[i]);

  // Per-signature VRI dicts
  for (let i = 0; i < args.vriEntries.length; i++) {
    const e = args.vriEntries[i];
    const certIndices = e.certHashes.map((h) => args.certHashes.indexOf(h)).filter((idx) => idx >= 0);
    const certRefs = certIndices.map((idx) => `${certNums[idx]} 0 R`).join(' ');
    const ocspRefs = e.ocspIndices.map((idx) => `${ocspNums[idx]} 0 R`).join(' ');
    const crlRefs = e.crlIndices.map((idx) => `${crlNums[idx]} 0 R`).join(' ');
    let body = `${vriNums[i]} 0 obj\n<<\n/Type /VRI\n`;
    if (certRefs) body += `/Cert [${certRefs}]\n`;
    if (ocspRefs) body += `/OCSP [${ocspRefs}]\n`;
    if (crlRefs) body += `/CRL [${crlRefs}]\n`;
    body += `>>\nendobj\n`;
    offsets[`${vriNums[i]}.0`] = PDF_END + appended.length;
    refsWritten.push({ num: vriNums[i], gen: 0 });
    appended += body;
  }

  // VRI parent dict mapping vriKey → vriRef
  let vriDict = `${vriDictNum} 0 obj\n<<\n`;
  for (let i = 0; i < args.vriEntries.length; i++) {
    vriDict += `/${args.vriEntries[i].vriKey} ${vriNums[i]} 0 R\n`;
  }
  vriDict += `>>\nendobj\n`;
  offsets[`${vriDictNum}.0`] = PDF_END + appended.length;
  refsWritten.push({ num: vriDictNum, gen: 0 });
  appended += vriDict;

  // DSS dict
  let dss = `${dssNum} 0 obj\n<<\n/Type /DSS\n`;
  if (certNums.length) dss += `/Certs [${certNums.map((n) => `${n} 0 R`).join(' ')}]\n`;
  if (ocspNums.length) dss += `/OCSPs [${ocspNums.map((n) => `${n} 0 R`).join(' ')}]\n`;
  if (crlNums.length) dss += `/CRLs [${crlNums.map((n) => `${n} 0 R`).join(' ')}]\n`;
  dss += `/VRI ${vriDictNum} 0 R\n>>\nendobj\n`;
  offsets[`${dssNum}.0`] = PDF_END + appended.length;
  refsWritten.push({ num: dssNum, gen: 0 });
  appended += dss;

  // Replacement catalog with /DSS entry added
  const rootObjMatch = fullText.match(new RegExp(`${rootRefNum}\\s+${rootRefGen}\\s+obj\\s*([\\s\\S]*?)\\s*endobj`));
  let catalogReplacement = '';
  if (rootObjMatch) {
    const inner = rootObjMatch[1];
    let newInner: string;
    if (/\/DSS\s+\d+\s+\d+\s+R/.test(inner)) {
      newInner = inner.replace(/\/DSS\s+\d+\s+\d+\s+R/, `/DSS ${dssNum} 0 R`);
    } else {
      newInner = inner.replace(/>>\s*$/, `/DSS ${dssNum} 0 R\n>>`);
    }
    catalogReplacement = `${newCatalogNum} ${rootRefGen} obj\n${newInner}\nendobj\n`;
  } else {
    catalogReplacement = `${newCatalogNum} ${rootRefGen} obj\n<< /Type /Catalog /DSS ${dssNum} 0 R >>\nendobj\n`;
  }
  offsets[`${newCatalogNum}.${rootRefGen}`] = PDF_END + appended.length;
  refsWritten.push({ num: newCatalogNum, gen: rootRefGen });
  appended += catalogReplacement;

  // xref + trailer
  let xref = 'xref\n0 1\n0000000000 65535 f \n';
  const sortedRefs = [...refsWritten].sort((a, b) => a.num - b.num);
  let i = 0;
  while (i < sortedRefs.length) {
    let j = i;
    while (j + 1 < sortedRefs.length && sortedRefs[j + 1].num === sortedRefs[j].num + 1) j++;
    xref += `${sortedRefs[i].num} ${j - i + 1}\n`;
    for (let k = i; k <= j; k++) {
      const r = sortedRefs[k];
      const off = offsets[`${r.num}.${r.gen}`];
      xref += `${String(off).padStart(10, '0')} ${String(r.gen).padStart(5, '0')} n \n`;
    }
    i = j + 1;
  }
  const xrefStart = PDF_END + appended.length;
  appended += xref;
  let trailer = `trailer\n<<\n/Size ${newSize}\n/Prev ${startxref}\n/Root ${rootRef}\n`;
  if (infoMatch) trailer += `/Info ${infoMatch[1]}\n`;
  if (idMatch) trailer += `/ID ${idMatch[1]}\n`;
  trailer += `>>\nstartxref\n${xrefStart}\n%%EOF\n`;
  appended += trailer;

  return new Uint8Array(Buffer.concat([Buffer.from(args.pdfBytes), Buffer.from(appended, 'latin1')]));
}

ipcMain.handle('app:encryptPdf', async (
  _event,
  inputBytes: Uint8Array,
  outputPath: string,
  userPassword: string,
  ownerPassword: string,
  keyLength: 40 | 128 | 256 = 256,
  cipherMode: 'AESV3' | 'AESV4' = 'AESV3',
  enableIntegrity = false,
): Promise<{ ok: boolean; error?: string; via?: 'native' | 'wasm' | 'binary' }> => {
  // Native AES-256 encryption (PDF 2.0 §7.6.4 + ISO/TS 32003:2023)
  // implemented in packages/core/src/security/encryption-writer.ts.
  //   AESV3 → V=5/R=6 AES-256-CBC (the PDF 2.0 baseline)
  //   AESV4 → V=6/R=7 AES-256-GCM (ISO/TS 32003 — authenticated)
  // For 40-bit (RC4) or 128-bit AES-128 we still fall back to qpdf —
  // those revisions are deprecated in PDF 2.0.
  if (keyLength === 256) {
    try {
      // Import from subpaths to avoid pulling pdfjs-dist (ESM-only) into the
      // main-process CJS bundle via the package barrel.
      const { encryptPdfNative } = await import('../../../../packages/core/src/security/encryption-writer');
      const { PDFDocumentModel } = await import('../../../../packages/core/src/parser/document-model');
      const { DeveloperExtensionsManager, TS_EXTENSIONS } = await import('../../../../packages/core/src/extensions/developer-extensions-manager');
      // Re-save the input via pdf-lib first to normalise the byte layout
      // — the native encrypt assumes traditional xref tables, no object
      // streams, and direct strings. Most input PDFs already meet this
      // but normalising keeps the post-processor simple.
      const model = new PDFDocumentModel();
      await model.load(inputBytes);
      // ISO/TS 32003 §5: producers using /CFM /AESV4 must declare
      // their conformance via /Extensions /ISO_ ExtensionLevel 32003.
      const tsExtensions: typeof TS_EXTENSIONS[keyof typeof TS_EXTENSIONS][] = [];
      if (cipherMode === 'AESV4') tsExtensions.push(TS_EXTENSIONS.ISO_TS_32003);
      if (enableIntegrity) tsExtensions.push(TS_EXTENSIONS.ISO_TS_32004);
      if (tsExtensions.length) {
        new DeveloperExtensionsManager(model).ensureISO(tsExtensions);
      }
      const normalised = await model.getDocument().save({ useObjectStreams: false });
      const out = encryptPdfNative(normalised, {
        userPassword,
        ownerPassword,
        // /P = -4 → bit pattern 11111111111111111111111111111100
        // (all permissions granted; bits 1-2 reserved as 0 per spec)
        permissions: -4,
        encryptMetadata: true,
        cipherMode,
        enableIntegrity,
      });
      fs.writeFileSync(outputPath, Buffer.from(out));
      return { ok: true, via: 'native' };
    } catch (nativeErr: any) {
      console.warn('Native R6 encryption failed, falling back to qpdf-wasm:', nativeErr?.message);
    }
  }

  // qpdf-wasm fallback (handles 40-bit / 128-bit revisions natively, and
  // catches any input that the native post-processor can't handle).
  try {
    const qpdfModule = (await import('@neslinesli93/qpdf-wasm')).default;
    const { createRequire } = await import('module');
    const require = createRequire(import.meta.url);
    const wasmPath = require.resolve('@neslinesli93/qpdf-wasm/dist/qpdf.wasm');
    const qpdf = await qpdfModule({ locateFile: () => wasmPath });
    (qpdf.FS as any).writeFile('/in.pdf', inputBytes);
    const code = qpdf.callMain([
      '--encrypt', userPassword, ownerPassword, String(keyLength),
      '--', '/in.pdf', '/out.pdf',
    ]);
    if (code !== 0) throw new Error(`qpdf-wasm exited with code ${code}`);
    const out = qpdf.FS.readFile('/out.pdf');
    fs.writeFileSync(outputPath, Buffer.from(out));
    return { ok: true, via: 'wasm' };
  } catch (wasmErr: any) {
    console.warn('qpdf-wasm failed, falling back to system qpdf:', wasmErr?.message);
  }

  // Last-resort: shell out to a system qpdf binary
  const { spawn } = await import('child_process');
  const os = await import('os');
  const tmpIn = path.join(os.tmpdir(), `pdfeditor-enc-in-${Date.now()}.pdf`);
  fs.writeFileSync(tmpIn, Buffer.from(inputBytes));
  return new Promise<{ ok: boolean; error?: string; via?: 'binary' }>((resolve) => {
    const args = [
      '--encrypt', userPassword, ownerPassword, String(keyLength),
      '--', tmpIn, outputPath,
    ];
    const child = spawn('qpdf', args);
    let stderr = '';
    child.stderr.on('data', (b) => { stderr += b.toString(); });
    child.on('error', (err) => {
      try { fs.unlinkSync(tmpIn); } catch {}
      resolve({ ok: false, error: `Native and qpdf-wasm and system qpdf all unavailable: ${err.message}` });
    });
    child.on('close', (code) => {
      try { fs.unlinkSync(tmpIn); } catch {}
      if (code === 0) resolve({ ok: true, via: 'binary' });
      else resolve({ ok: false, error: stderr || `qpdf exited with code ${code}` });
    });
  });
});

// File path the OS asked us to open at cold start (Finder double-click, drop on
// dock icon, or `open -a "AnyEditor" file.pdf`).
let pendingOpenPath: string | null = null;

// macOS: 'open-file' fires *before* app is ready when launched via Finder
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (mainWindow && !mainWindow.isDestroyed()) {
    sendOpenFile(filePath);
  } else {
    pendingOpenPath = filePath;
  }
});

// Windows / Linux: file path comes through process.argv
function findArgvPath(argv: string[]): string | null {
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('-') || arg.startsWith('--')) continue;
    if (arg.toLowerCase().endsWith('.pdf') && fs.existsSync(arg)) return arg;
  }
  return null;
}

function sendOpenFile(filePath: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const data = fs.readFileSync(filePath);
    mainWindow.webContents.send('file:opened', { path: filePath, data: new Uint8Array(data) });
  } catch (e) {
    console.error('Failed to open file from OS:', filePath, e);
  }
}

// Single-instance: when a user opens another PDF while the app is running,
// route it to the existing window instead of spawning a new instance.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      const argPath = findArgvPath(argv);
      if (argPath) sendOpenFile(argPath);
    }
  });

  app.whenReady().then(() => {
    createWindow();
    // Wait for the renderer to be ready before sending file events
    mainWindow!.webContents.once('did-finish-load', () => {
      const argPath = findArgvPath(process.argv);
      if (argPath) sendOpenFile(argPath);
      else if (pendingOpenPath) sendOpenFile(pendingOpenPath);
      pendingOpenPath = null;
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}
