import { PDFDocumentModel } from './parser/document-model';
import { PDFPageManager } from './pages/page-manager';
import { AnnotationManager } from './annotations/annotation-manager';
import { FormManager } from './forms/form-manager';
import { TextExtractor } from './text/text-extractor';
import { BookmarkManager } from './bookmarks/bookmark-manager';
import { MetadataManager } from './metadata/metadata-manager';
import { SecurityManager } from './security/security-manager';
import type { PDFDocumentInfo } from './types';

export class PDFEngine {
  readonly document: PDFDocumentModel;
  readonly pages: PDFPageManager;
  readonly annotations: AnnotationManager;
  readonly forms: FormManager;
  readonly text: TextExtractor;
  readonly bookmarks: BookmarkManager;
  readonly metadata: MetadataManager;
  readonly security: SecurityManager;

  constructor() {
    this.document = new PDFDocumentModel();
    this.pages = new PDFPageManager(this.document);
    this.annotations = new AnnotationManager(this.document);
    this.forms = new FormManager(this.document);
    this.text = new TextExtractor();
    this.bookmarks = new BookmarkManager();
    this.metadata = new MetadataManager(this.document);
    this.security = new SecurityManager(this.document);
  }

  async open(data: Uint8Array | ArrayBuffer): Promise<PDFDocumentInfo> {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    await this.document.load(bytes);
    await this.text.load(bytes);
    await this.bookmarks.load(bytes);
    return this.document.getInfo();
  }

  async openFile(path: string): Promise<PDFDocumentInfo> {
    await this.document.loadFromFile(path);
    const bytes = this.document.getBytes();
    await this.text.load(bytes);
    await this.bookmarks.load(bytes);
    return this.document.getInfo();
  }

  async save(): Promise<Uint8Array> {
    return this.document.save();
  }

  isLoaded(): boolean {
    return this.document.isLoaded();
  }
}
