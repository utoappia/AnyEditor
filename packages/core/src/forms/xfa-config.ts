/**
 * XFA Config Packet per §18.
 *
 * Parses the <config> packet for:
 * - present: fonts, locale, window
 * - pdf: version, tagged, compress
 * - agent: timeout, warnings
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface XfaFontConfig {
  name: string;
  src?: string;
  embed?: boolean;
  typeface?: string;
  family?: string;
  weight?: string;
  style?: string;
  size?: string;
}

export interface XfaPresentConfig {
  defaultLocale?: string;
  fonts: XfaFontConfig[];
  messageCatalog?: string;
  window?: {
    type?: string;
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    title?: string;
  };
}

export interface XfaPdfConfig {
  version?: string;
  adobeExtensionLevel?: number;
  linearized?: boolean;
  tagged?: boolean;
  compress?: boolean;
  xdc?: string;
}

export interface XfaAgentConfig {
  scriptTimeout?: number;
  maxMemory?: number;
  warningMode?: 'messageBox' | 'console' | 'silent';
}

export interface XfaConfigData {
  present?: XfaPresentConfig;
  pdf?: XfaPdfConfig;
  agent?: XfaAgentConfig;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/**
 * Parse the config packet XML into structured config data.
 */
export function parseConfigPacket(xml: string): XfaConfigData {
  const config: XfaConfigData = {};

  config.present = parsePresent(xml);
  config.pdf = parsePdf(xml);
  config.agent = parseAgent(xml);

  return config;
}

function parsePresent(xml: string): XfaPresentConfig {
  const present: XfaPresentConfig = { fonts: [] };

  const presentMatch = /<present\b[^>]*>([\s\S]*?)<\/present\s*>/.exec(xml);
  if (!presentMatch) return present;

  const body = presentMatch[1];

  // Default locale
  const localeMatch = /<defaultLocale\b[^>]*?>([\s\S]*?)<\/defaultLocale\s*>/.exec(body);
  if (localeMatch) present.defaultLocale = localeMatch[1].trim();

  // Fonts
  const fontRe = /<font\b([^>]*)>/g;
  let fm: RegExpExecArray | null;
  while ((fm = fontRe.exec(body))) {
    const fa = fm[1];
    present.fonts.push({
      name: getAttr(fa, 'name') ?? '',
      src: getAttr(fa, 'src'),
      embed: parseBool(getAttr(fa, 'embed')),
      typeface: getAttr(fa, 'typeface'),
      family: getAttr(fa, 'family'),
      weight: getAttr(fa, 'weight'),
      style: getAttr(fa, 'style'),
      size: getAttr(fa, 'size'),
    });
  }

  // Window
  const windowMatch = /<window\b([^>]*)\/?>/.exec(body);
  if (windowMatch) {
    const attrs = windowMatch[1];
    present.window = {
      type: getAttr(attrs, 'type'),
      x: getNumAttr(attrs, 'x'),
      y: getNumAttr(attrs, 'y'),
      w: getNumAttr(attrs, 'w'),
      h: getNumAttr(attrs, 'h'),
      title: getAttr(attrs, 'title'),
    };
  }

  return present;
}

function parsePdf(xml: string): XfaPdfConfig {
  const pdf: XfaPdfConfig = {};

  const pdfMatch = /<pdf\b([^>]*)\/?>/.exec(xml) ?? /<pdf\b([^>]*)>([\s\S]*?)<\/pdf\s*>/.exec(xml);
  if (!pdfMatch) return pdf;

  const attrs = pdfMatch[1];
  pdf.version = getAttr(attrs, 'version');
  pdf.adobeExtensionLevel = getNumAttr(attrs, 'adobeExtensionLevel');
  pdf.linearized = parseBool(getAttr(attrs, 'linearized'));
  pdf.tagged = parseBool(getAttr(attrs, 'tagged'));
  pdf.compress = parseBool(getAttr(attrs, 'compress'), /* defaultTrue */ true);
  pdf.xdc = getAttr(attrs, 'xdc');

  return pdf;
}

function parseAgent(xml: string): XfaAgentConfig {
  const agent: XfaAgentConfig = {};

  const agentMatch = /<agent\b([^>]*)\/?>/.exec(xml) ?? /<agent\b([^>]*)>([\s\S]*?)<\/agent\s*>/.exec(xml);
  if (!agentMatch) return agent;

  const attrs = agentMatch[1];
  agent.scriptTimeout = getNumAttr(attrs, 'scriptTimeout');
  agent.maxMemory = getNumAttr(attrs, 'maxMemory');
  const wm = getAttr(attrs, 'warningMode');
  if (wm === 'messageBox' || wm === 'console' || wm === 'silent') {
    agent.warningMode = wm;
  }

  return agent;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getAttr(attrs: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\b${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = re.exec(attrs);
  return m?.[1] ?? m?.[2] ?? undefined;
}

function getNumAttr(attrs: string, name: string): number | undefined {
  const v = getAttr(attrs, name);
  return v != null ? parseInt(v, 10) : undefined;
}

/**
 * Parse a boolean attribute value.
 * Accepts '1', 'true', 'yes', or any non-empty string as true.
 * '0', 'false', 'no', empty string, or undefined as false.
 * When defaultTrue is true, the default (undefined/empty) is true.
 */
function parseBool(val: string | undefined, defaultTrue: boolean = false): boolean {
  if (val == null || val === '') return defaultTrue;
  const lower = val.toLowerCase();
  if (lower === '0' || lower === 'false' || lower === 'no') return false;
  // '1', 'true', 'yes', or any non-empty string = true
  return true;
}
