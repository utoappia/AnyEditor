/**
 * Optional Content Group (OCG / "layers") read & toggle support.
 * Per ISO 32000-2 §8.11. pdfjs handles the rendering when the config changes.
 */

export interface OcgLayer {
  /** pdfjs's internal id for the OCG */
  id: string;
  /** Display name */
  name: string;
  /** Whether this layer is currently visible */
  visible: boolean;
  /** Optional grouping label (set when the layer is part of an /Order tree) */
  group?: string;
}

export class OcgManager {
  private pdfjsDoc: any = null;
  private config: any = null;

  setPdfjsDoc(doc: any): void {
    this.pdfjsDoc = doc;
    this.config = null;
  }

  async hasLayers(): Promise<boolean> {
    if (!this.pdfjsDoc) return false;
    const cfg = await this.getConfig();
    if (!cfg) return false;
    const order = cfg.getOrder?.();
    return Array.isArray(order) && order.length > 0;
  }

  async list(): Promise<OcgLayer[]> {
    if (!this.pdfjsDoc) return [];
    const cfg = await this.getConfig();
    if (!cfg) return [];
    const groups = cfg.getGroups?.() ?? {};
    const order = cfg.getOrder?.() ?? [];

    const out: OcgLayer[] = [];
    const walk = (node: any, group?: string) => {
      if (typeof node === 'string') {
        const g = groups[node];
        if (g) out.push({ id: node, name: g.name ?? node, visible: !!g.visible, group });
      } else if (Array.isArray(node)) {
        // First entry is the label (or RBGroup marker), rest are children
        const [head, ...rest] = node;
        const label = typeof head === 'string' ? head : group;
        for (const item of rest) walk(item, label);
      } else if (node && node.name && node.order) {
        for (const item of node.order) walk(item, node.name);
      }
    };
    for (const node of order) walk(node);

    // Surface any layers not explicitly in the order tree
    const seen = new Set(out.map((l) => l.id));
    for (const id of Object.keys(groups)) {
      if (!seen.has(id)) {
        out.push({ id, name: groups[id]?.name ?? id, visible: !!groups[id]?.visible });
      }
    }
    return out;
  }

  async setVisible(id: string, visible: boolean): Promise<void> {
    if (!this.pdfjsDoc) return;
    const cfg = await this.getConfig();
    if (!cfg) return;
    cfg.setVisibility(id, visible);
    // Renderer is responsible for re-rendering pages after this.
  }

  /**
   * Get the current pdfjs OptionalContentConfig. Cached because pdfjs
   * returns a Promise the first time but the underlying config object is
   * the same instance.
   */
  private async getConfig(): Promise<any> {
    if (this.config) return this.config;
    if (!this.pdfjsDoc.getOptionalContentConfig) return null;
    this.config = await this.pdfjsDoc.getOptionalContentConfig();
    return this.config;
  }

  getCurrentConfig(): any {
    return this.config;
  }
}
