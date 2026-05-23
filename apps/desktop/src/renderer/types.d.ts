export interface ConformanceRule {
  id: string;
  description: string;
  pass: boolean;
  detail?: string;
}

export interface ConformanceReport {
  claimed: { pdfa: string | null; pdfaConformance: string | null; pdfua: string | null };
  pdfa: ConformanceRule[];
  pdfua: ConformanceRule[];
  wtpdf: ConformanceRule[];
  security: ConformanceRule[];
  pdfaSummary: 'pass' | 'fail' | 'not-claimed';
  pdfuaSummary: 'pass' | 'fail' | 'not-claimed';
  wtpdfSummary: 'pass' | 'fail' | 'not-claimed';
  securitySummary: 'pass' | 'fail' | 'not-claimed';
}

export interface SecurityInfo {
  encrypted: boolean;
  algorithm?: string;
  keyLength?: number;
  permissions: {
    printing: boolean;
    modifying: boolean;
    copying: boolean;
    annotating: boolean;
    fillingForms: boolean;
    contentAccessibility: boolean;
    documentAssembly: boolean;
    highQualityPrint: boolean;
  };
}

interface ElectronAPI {
  openFile(): Promise<{ path: string; data: Uint8Array } | null>;
  openAnyFile(): Promise<{ path: string; data: Uint8Array } | null>;
  saveFileDialog(
    defaultPath?: string,
    filters?: Array<{ name: string; extensions: string[] }>,
  ): Promise<string | null>;
  saveFile(filePath: string, data: Uint8Array): Promise<boolean>;
  readFile(filePath: string): Promise<Uint8Array>;
  print(data?: Uint8Array): Promise<{ ok: boolean; tempFile?: string }>;
  openExternal(url: string): Promise<void>;
  openAttachment(fileName: string, data: Uint8Array): Promise<{ ok: boolean; path: string; error?: string }>;
  encryptPdf(
    inputBytes: Uint8Array,
    outputPath: string,
    userPassword: string,
    ownerPassword: string,
    keyLength?: 40 | 128 | 256,
  ): Promise<{ ok: boolean; error?: string }>;
  decryptPdf(
    pdfBytes: Uint8Array,
    password: string,
    ownerPassword?: string,
  ): Promise<{ plaintext: Uint8Array; cipherMode: string } | { error: string }>;
  verifySignatures(pdfBytes: Uint8Array): Promise<{
    signatures: Array<{
      fieldName: string;
      digestValid: boolean;
      certSubject: string | null;
      signedAt: string | null;
      reason: string | null;
      location: string | null;
      coversWholeDocument: boolean;
      error?: string;
    }>;
  }>;
  signPdf(
    pdfBytes: Uint8Array,
    pkcs12Bytes: Uint8Array,
    password: string,
    options?: {
      reason?: string;
      location?: string;
      name?: string;
      contactInfo?: string;
      externalPkcs11?: {
        modulePath: string;
        slotId: string;
        certHandle: string;
        pin: string;
        certDerBase64: string;
      };
    },
  ): Promise<{ ok: boolean; signedBytes?: Uint8Array; error?: string }>;
  createPkcs12(
    identity: { commonName: string; organization?: string; organizationalUnit?: string; countryName?: string; emailAddress?: string },
    password: string,
    validityDays?: number,
  ): Promise<{ ok: boolean; p12Bytes?: Uint8Array; error?: string }>;
  flattenViewToPdf(): Promise<{ ok: boolean; pdfBytes?: Uint8Array; error?: string }>;
  embedAttachmentsInPdf(
    pdfBytes: Uint8Array,
    attachments: Array<{
      filename: string;
      bytes: Uint8Array;
      rect: { x: number; y: number; width: number; height: number };
    }>,
  ): Promise<{ ok: boolean; pdfBytes?: Uint8Array; error?: string }>;
  capturePageRegion(rect: { x: number; y: number; width: number; height: number }): Promise<{ ok: boolean; pngBase64?: string; error?: string }>;
  sendMailWithAttachment(args: {
    to: string;
    subject: string;
    body: string;
    attachmentBytes: Uint8Array;
    attachmentFileName: string;
  }): Promise<{ ok: boolean; error?: string }>;
  pkcs11Detect(modulePath: string): Promise<{
    ok: boolean;
    error?: string;
    slots?: Array<{
      slotId: string;
      description: string;
      tokenLabel: string | null;
      tokenSerial: string | null;
      certs: Array<{ handle: string; subject: string; issuer: string; derBase64: string }>;
    }>;
  }>;
  pkcs11Sign(
    modulePath: string,
    slotId: string,
    certHandle: string,
    pin: string,
    dataDigest: Uint8Array,
    digestAlg?: 'sha256' | 'sha384' | 'sha512',
  ): Promise<{ ok: boolean; signature?: Uint8Array; error?: string }>;
  checkConformance(pdfBytes: Uint8Array): Promise<ConformanceReport>;
  getSecurityInfo(pdfBytes: Uint8Array): Promise<SecurityInfo>;
  upgradeToLTV(pdfBytes: Uint8Array): Promise<{ ok: boolean; error?: string; upgradedBytes?: Uint8Array; sigCount?: number; certCount?: number; ocspCount?: number; crlCount?: number }>;
  addDocumentTimestamp(pdfBytes: Uint8Array, options?: { tsaUrl?: string }): Promise<{ ok: boolean; signedBytes?: Uint8Array; error?: string }>;

  onMenuOpen(callback: () => void): void;
  onMenuSave(callback: () => void): void;
  onMenuSaveAs(callback: () => void): void;
  onMenuExportEncrypted(callback: () => void): void;
  onMenuExportFlat(callback: () => void): void;
  onMenuPrint(callback: () => void): void;
  onMenuFind(callback: () => void): void;
  onMenuZoomIn(callback: () => void): void;
  onMenuZoomOut(callback: () => void): void;
  onMenuFitWidth(callback: () => void): void;
  onMenuFitPage(callback: () => void): void;
  onMenuToggleSidebar(callback: () => void): void;
  onMenuRotateCW(callback: () => void): void;
  onMenuRotateCCW(callback: () => void): void;
  onMenuFirstPage(callback: () => void): void;
  onMenuLastPage(callback: () => void): void;
  onMenuPrevPage(callback: () => void): void;
  onMenuNextPage(callback: () => void): void;
  onMenuPreferences(callback: () => void): void;
  onMenuUpgradeLTV(callback: () => void): void;
  onMenuAddTimestamp(callback: () => void): void;
  onFileOpened(callback: (event: any, data: { path: string; data: Uint8Array }) => void): void;
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
