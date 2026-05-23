/**
 * XFA Rich Text (XHTML subset) per §5 and §27.
 *
 * Parses the XHTML content used in `<value contentType="text/html">`,
 * captions, and tooltips. Supports the XHTML subset that XFA permits:
 *   <body>, <p>, <h1>-<h6>, <ul>, <ol>, <li>, <table>, <a>, <span>,
 *   <b>, <i>, <u>, <strong>, <em>, <sub>, <sup>, <br/>, <img/>
 *
 * Output modes:
 *   - html: safe HTML string
 *   - text: plain text (strip tags)
 *   - markdown: simplified markdown
 */

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export type RichTextOutput = 'html' | 'text' | 'markdown';

/**
 * Parse XFA rich text (XHTML) content and render it.
 * Handles namespace prefixes (xfa:, html:) gracefully.
 */
export function renderRichText(xhtml: string, output: RichTextOutput = 'html'): string {
  if (!xhtml) return '';

  // Strip XML declaration and extract body content
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(xhtml);
  const content = bodyMatch ? bodyMatch[1] : xhtml;

  switch (output) {
    case 'html':    return toSafeHtml(content);
    case 'text':    return toPlainText(content);
    case 'markdown': return toMarkdown(content);
  }
}

// ---------------------------------------------------------------------------
// HTML sanitization
// ---------------------------------------------------------------------------

const ALLOWED_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'table', 'tr', 'td', 'th', 'thead', 'tbody',
  'a', 'span', 'b', 'i', 'u', 'strong', 'em', 'sub', 'sup',
  'br', 'img', 'div', 'hr', 'blockquote', 'pre', 'code',
]);

const ALLOWED_ATTRS = new Set([
  'href', 'target', 'alt', 'title', 'class', 'style', 'src',
  'colspan', 'rowspan', 'width', 'height', 'align', 'valign',
]);

/**
 * Sanitize XHTML to safe HTML, stripping script tags and dangerous attributes.
 */
function toSafeHtml(xhtml: string): string {
  let result = '';

  // Remove script/style elements entirely
  let cleaned = xhtml.replace(/<script\b[\s\S]*?<\/script\s*>/gi, '');
  cleaned = cleaned.replace(/<style\b[\s\S]*?<\/style\s*>/gi, '');

  // Remove namespace prefixes from tags
  cleaned = cleaned.replace(/<(\/?)([\w-]+):([\w-]+)/g, '<$1$3');

  // Process tags
  const re = /<(\/?)([\w-]+)((?:\s+[^>]*)?)\s*(\/?)>/g;
  let lastIdx = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(cleaned))) {
    // Text before this tag
    result += escapeHtml(cleaned.slice(lastIdx, m.index));
    lastIdx = m.index + m[0].length;

    const isClose = m[1] === '/';
    const tagName = m[2].toLowerCase();
    const attrs = m[3];
    const selfClose = m[4] === '/';

    if (isClose) {
      if (ALLOWED_TAGS.has(tagName)) {
        result += `</${tagName}>`;
      }
      continue;
    }

    if (ALLOWED_TAGS.has(tagName)) {
      const safeAttrs = sanitizeAttrs(attrs);
      if (selfClose && tagName === 'br') {
        result += `<br${safeAttrs}/>`;
      } else if (selfClose && tagName === 'img') {
        result += `<img${safeAttrs}/>`;
      } else if (selfClose) {
        result += `<${tagName}${safeAttrs}></${tagName}>`;
      } else {
        result += `<${tagName}${safeAttrs}>`;
      }
    }
  }

  result += escapeHtml(cleaned.slice(lastIdx));
  return result;
}

function sanitizeAttrs(attrStr: string): string {
  const re = /(\w[\w-]*)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  const parts: string[] = [];
  while ((m = re.exec(attrStr))) {
    const name = m[1].toLowerCase();
    if (ALLOWED_ATTRS.has(name)) {
      // Strip event handlers
      if (name.startsWith('on')) continue;
      // Sanitize href — allow http/https/mailto only
      if (name === 'href') {
        const val = m[2].trim().toLowerCase();
        if (!val.startsWith('http://') && !val.startsWith('https://') &&
            !val.startsWith('mailto:') && !val.startsWith('#')) {
          continue;
        }
      }
      parts.push(` ${name}="${escapeAttr(m[2])}"`);
    }
  }
  return parts.join('');
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ---------------------------------------------------------------------------
// Plain text extraction
// ---------------------------------------------------------------------------

function toPlainText(xhtml: string): string {
  // Strip namespace prefixes
  let cleaned = xhtml.replace(/<(\/?)([\w-]+):([\w-]+)/g, '<$1$3');
  // Replace <br> with newline
  cleaned = cleaned.replace(/<br\s*\/?>/gi, '\n');
  // Block-level tags → newlines
  cleaned = cleaned.replace(/<\/?(p|h[1-6]|div|li|tr|blockquote)\b[^>]*>/gi, '\n');
  // Remove all remaining tags
  cleaned = cleaned.replace(/<[^>]*>/g, '');
  // Decode entities
  cleaned = cleaned.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  // Collapse whitespace
  cleaned = cleaned.replace(/[ \t]+/g, ' ');
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n');
  return cleaned.trim();
}

// ---------------------------------------------------------------------------
// Markdown conversion
// ---------------------------------------------------------------------------

function toMarkdown(xhtml: string): string {
  // Strip namespace prefixes
  let cleaned = xhtml.replace(/<(\/?)([\w-]+):([\w-]+)/g, '<$1$3');
  let md = '';

  // Convert headings
  cleaned = cleaned.replace(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/gi, (_, c) => `# ${toPlainText(c)}\n\n`);
  cleaned = cleaned.replace(/<h2\b[^>]*>([\s\S]*?)<\/h2\s*>/gi, (_, c) => `## ${toPlainText(c)}\n\n`);
  cleaned = cleaned.replace(/<h3\b[^>]*>([\s\S]*?)<\/h3\s*>/gi, (_, c) => `### ${toPlainText(c)}\n\n`);
  cleaned = cleaned.replace(/<h4\b[^>]*>([\s\S]*?)<\/h4\s*>/gi, (_, c) => `#### ${toPlainText(c)}\n\n`);
  cleaned = cleaned.replace(/<h5\b[^>]*>([\s\S]*?)<\/h5\s*>/gi, (_, c) => `##### ${toPlainText(c)}\n\n`);
  cleaned = cleaned.replace(/<h6\b[^>]*>([\s\S]*?)<\/h6\s*>/gi, (_, c) => `###### ${toPlainText(c)}\n\n`);

  // Convert bold/italic
  cleaned = cleaned.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)\s*>/gi, '**$1**');
  cleaned = cleaned.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)\s*>/gi, '*$1*');

  // Convert links
  cleaned = cleaned.replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_, attrs, text) => {
    const hrefMatch = /href="([^"]*)"/.exec(attrs);
    const href = hrefMatch ? hrefMatch[1] : '';
    return href ? `[${toPlainText(text)}](${href})` : toPlainText(text);
  });

  // Convert list items
  cleaned = cleaned.replace(/<li\b[^>]*>([\s\S]*?)<\/li\s*>/gi, '- $1\n');

  // Convert tables to markdown
  cleaned = cleaned.replace(/<table\b[^>]*>([\s\S]*?)<\/table\s*>/gi, (_: string, body: string) => {
    const rows: string[] = [];
    const rowMatch = /<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi;
    let rm: RegExpExecArray | null;
    let isFirstRow = true;
    while ((rm = rowMatch.exec(body))) {
      const cells: string[] = [];
      const cellMatch = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]\s*>/gi;
      let cm: RegExpExecArray | null;
      while ((cm = cellMatch.exec(rm[1]))) {
        cells.push(toPlainText(cm[1]).trim());
      }
      rows.push('| ' + cells.join(' | ') + ' |');
      if (isFirstRow) {
        rows.push('| ' + cells.map(() => '---').join(' | ') + ' |');
        isFirstRow = false;
      }
    }
    return '\n' + rows.join('\n') + '\n\n';
  });

  // Remove remaining tags
  md = cleaned.replace(/<[^>]*>/g, '');
  // Decode entities
  md = md.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  // Collapse whitespace
  md = md.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n');
  return md.trim();
}

// ---------------------------------------------------------------------------
// ExData handler per §5.3
// ---------------------------------------------------------------------------

/**
 * Parse exData content and render to display string.
 * exData can contain HTML, XML, or other content types.
 */
export function renderExData(
  content: string,
  contentType: string,
  output: RichTextOutput = 'text',
): string {
  if (!content) return '';

  if (contentType === 'text/html' || contentType.includes('html')) {
    return renderRichText(content, output);
  }

  if (contentType === 'text/xml' || contentType.includes('xml')) {
    // For XML exData, extract the text content
    return toPlainText(content);
  }

  if (contentType === 'text/plain' || contentType.includes('plain')) {
    return content;
  }

  // Default: treat as text
  return toPlainText(content);
}
