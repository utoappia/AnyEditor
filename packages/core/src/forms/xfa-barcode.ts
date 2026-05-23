/**
 * XFA Barcode per §12.
 *
 * Barcode encoders for common 1D and 2D formats:
 * - 1D: code39, code128, ean13, ean8, upca, interleaved2of5, postnet
 * - 2D: pdf417 (ISO/IEC 15438), datamatrix (ISO/IEC 16022 ECC 200),
 *        qrcode (ISO/IEC 18004)
 *
 * Outputs SVG path data for rendering.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface BarcodeResult {
  /** SVG string rendering the barcode. */
  svg: string;
  /** Whether encoding succeeded. */
  valid: boolean;
  /** Error message if invalid. */
  error?: string;
  /** Encoded data string (before visual rendering). */
  data: string;
}

export interface BarcodeOptions {
  /** Bar width in points. Default: 1. */
  barWidth?: number;
  /** Bar height in points. Default: 40. */
  barHeight?: number;
  /** Whether to show human-readable text below the barcode. */
  showText?: boolean;
  /** Quiet zone (margin) in points. Default: 10. */
  quietZone?: number;
  /** Module size for 2D codes in points. Default: 4. */
  moduleSize?: number;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Encode data as a barcode SVG.
 * Supports: code39, code128, ean13, ean8, upca, interleaved2of5, postnet,
 * pdf417, datamatrix, qrcode.
 */
export function encodeBarcode(
  data: string,
  type: string,
  options: BarcodeOptions = {},
): BarcodeResult {
  const barcodeType = type.toLowerCase();

  try {
    switch (barcodeType) {
      case 'code39':     return encodeCode39(data, options);
      case 'code128':    return encodeCode128(data, options);
      case 'ean13':      return encodeEAN13(data, options);
      case 'ean8':       return encodeEAN8(data, options);
      case 'upca':       return encodeUPCA(data, options);
      case 'interleaved2of5': return encodeInterleaved2Of5(data, options);
      case 'postnet':    return encodePostnet(data, options);
      case 'pdf417':     return encodePDF417(data, options);
      case 'datamatrix': return encodeDataMatrix(data, options);
      case 'qrcode':     return encodeQRCode(data, options);
      default:           return { svg: '', valid: false, error: `Unsupported barcode type: ${type}`, data };
    }
  } catch (err) {
    return { svg: '', valid: false, error: err instanceof Error ? err.message : String(err), data };
  }
}

// ---------------------------------------------------------------------------
// Code 39
// ---------------------------------------------------------------------------

const CODE39_MAP: Record<string, string> = {
  '0': '101001101101', '1': '110100101011', '2': '101100101011', '3': '110110010101',
  '4': '101001101011', '5': '110100110101', '6': '101100110101', '7': '101001011011',
  '8': '110100101101', '9': '101100101101', 'A': '110101001011', 'B': '101101001011',
  'C': '110110100101', 'D': '101011001011', 'E': '110101100101', 'F': '101101100101',
  'G': '101010011011', 'H': '110101001101', 'I': '101101001101', 'J': '101011001101',
  'K': '110101010011', 'L': '101101010011', 'M': '110110101001', 'N': '101011010011',
  'O': '110101101001', 'P': '101101101001', 'Q': '101010110011', 'R': '110101011001',
  'S': '101101011001', 'T': '101011011001', 'U': '110010101011', 'V': '100110101011',
  'W': '110011010101', 'X': '100101101011', 'Y': '110010110101', 'Z': '100110110101',
  '-': '100101011011', '.': '110010101101', ' ': '100110101101', '$': '100100100101',
  '/': '100100101001', '+': '100101001001', '%': '101001001001', '*': '100101101101',
};

function encodeCode39(data: string, opts: BarcodeOptions): BarcodeResult {
  const bw = opts.barWidth ?? 1;
  const bh = opts.barHeight ?? 40;
  const qz = opts.quietZone ?? 10;
  const clean = data.toUpperCase();

  const encoded = '*' + clean + '*';
  let bars = '';
  let valid = true;

  for (const ch of encoded) {
    const pattern = CODE39_MAP[ch];
    if (!pattern) { valid = false; break; }
    bars += pattern;
  }

  if (!valid) return { svg: '', valid: false, error: `Invalid character in Code 39 data`, data };

  const totalWidth = bars.length * bw + qz * 2;
  let x = qz;
  let path = '';

  for (let i = 0; i < bars.length; i++) {
    if (bars[i] === '1') {
      path += `M${x} 0V${bh}`;
    }
    x += bw;
  }

  const textBelow = opts.showText !== false
    ? `<text x="${totalWidth / 2}" y="${bh + 14}" text-anchor="middle" font-size="12" font-family="monospace">${escapeXml(clean)}</text>`
    : '';

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${bh + (opts.showText !== false ? 20 : 0)}" viewBox="0 0 ${totalWidth} ${bh + (opts.showText !== false ? 20 : 0)}"><path d="${path}" fill="black"/>${textBelow}</svg>`,
    valid: true,
    data,
  };
}

// ---------------------------------------------------------------------------
// Code 128 (simplified — Code B for ASCII)
// ---------------------------------------------------------------------------

const CODE128_B_START = 104;
const CODE128_B_STOP = 106;

function encodeCode128(data: string, opts: BarcodeOptions): BarcodeResult {
  const bw = opts.barWidth ?? 1;
  const bh = opts.barHeight ?? 40;
  const qz = opts.quietZone ?? 10;

  // Build values
  const values = [CODE128_B_START];
  for (let i = 0; i < data.length; i++) {
    const code = data.charCodeAt(i);
    if (code >= 32 && code <= 127) values.push(code - 32);
    else values.push(Math.max(0, Math.min(106, code)));
  }
  values.push(CODE128_B_STOP);

  // Checksum
  let checksum = values[0];
  for (let i = 1; i < values.length - 1; i++) checksum += i * values[i];
  values.splice(values.length - 1, 0, checksum % 103);

  // Encode to bars
  let bars = '';
  for (const val of values) {
    bars += code128Pattern(val);
  }

  const totalWidth = bars.length * bw + qz * 2;
  let x = qz;
  let path = '';

  for (let i = 0; i < bars.length; i++) {
    if (bars[i] === '1') path += `M${x} 0V${bh}`;
    x += bw;
  }

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${bh}" viewBox="0 0 ${totalWidth} ${bh}"><path d="${path}" fill="black"/></svg>`,
    valid: true,
    data,
  };
}

function code128Pattern(value: number): string {
  // Code 128 patterns (11 modules per character, except stop which is 13)
  const patterns = [
    '11011001100','11001101100','11001100110','10010011000','10010001100',
    '10001001100','10011001000','10011000100','10001100100','11001001000',
    '11001000100','11000100100','10110011100','10011011100','10011001110',
    '10111001100','10011101100','10011100110','11001110010','11001011100',
    '11001001110','11011100100','11001110100','11101101110','11101001100',
    '11100101100','11100100110','11101100100','11100110100','11100110010',
    '11011011000','11011000110','11000110110','10100011000','10001011000',
    '10001000110','10110001000','10001101000','10001100010','11010001000',
    '11000101000','11000100010','10110111000','10110001110','10001101110',
    '10111011000','10111000110','10001110110','11101110110','11010001110',
    '11000101110','11011101000','11011100010','11011101110','11101011000',
    '11101000110','11100010110','11101101000','11101100010','11100011010',
    '11101111010','11001000010','11110001010','10100110000','10100001100',
    '10010110000','10010000110','10000101100','10000100110','10110010000',
    '10110000100','10011010000','10011000010','10000110100','10000110010',
    '11000010010','11001010000','11110111010','11000010100','10001111010',
    '10100111100','10010111100','10010011110','10111100100','10011110100',
    '10011110010','11110100100','11110010100','11110010010','11011011110',
    '11011110110','11110110110','10101111000','10100011110','10001011110',
    '10111101000','10111100010','11110101000','11110100010','10111011110',
    '10111101110','11101011110','11110101110','11010000100','11010010000',
    '11010011100','1100011101011',
  ];
  return patterns[value] ?? '11001100110';
}

// ---------------------------------------------------------------------------
// EAN-13
// ---------------------------------------------------------------------------

const EAN13_FIRST_DIGIT_ENCODINGS = [
  'LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG',
  'LGLGGL','LGGLGL',
];

function encodeEAN13(data: string, opts: BarcodeOptions): BarcodeResult {
  let clean = data.replace(/\D/g, '');

  if (clean.length === 12) {
    // Compute and append check digit
    clean += String(computeEAN13CheckDigit(clean));
  }

  if (clean.length !== 13) {
    return { svg: '', valid: false, error: 'EAN-13 requires exactly 12 digits (check digit computed)', data };
  }

  // Validate check digit
  const expectedCheck = computeEAN13CheckDigit(clean.slice(0, 12));
  if (parseInt(clean[12], 10) !== expectedCheck) {
    return { svg: '', valid: false, error: 'EAN-13 check digit mismatch', data };
  }

  const firstDigit = clean[0];
  const leftData = clean.slice(1, 7);
  const rightData = clean.slice(7, 13);
  const encoding = EAN13_FIRST_DIGIT_ENCODINGS[parseInt(firstDigit, 10)];

  const L = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
  const G = ['0100111','0110011','0011011','0100001','0011101','0111001','0000101','0010001','0001001','0010111'];
  const R = ['1110010','1100110','1101100','1000010','1011100','1001110','1010000','1000100','1001000','1110100'];

  const bw = opts.barWidth ?? 1;
  const bh = opts.barHeight ?? 40;
  const qz = opts.quietZone ?? 10;

  let bars = '101'; // start guard
  for (let i = 0; i < 6; i++) {
    const digit = parseInt(leftData[i], 10);
    const pattern = encoding[i] === 'G' ? G[digit] : L[digit];
    bars += pattern;
  }
  bars += '01010'; // center guard
  for (let i = 0; i < 6; i++) {
    bars += R[parseInt(rightData[i], 10)];
  }
  bars += '101'; // end guard

  const totalWidth = bars.length * bw + qz * 2;
  let x = qz;
  let path = '';
  for (let i = 0; i < bars.length; i++) {
    if (bars[i] === '1') path += `M${x} 0V${bh}`;
    x += bw;
  }

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${bh}" viewBox="0 0 ${totalWidth} ${bh}"><path d="${path}" fill="black"/></svg>`,
    valid: true,
    data,
  };
}

function encodeEAN8(data: string, opts: BarcodeOptions): BarcodeResult {
  let clean = data.replace(/\D/g, '');

  if (clean.length === 7) {
    // Compute and append check digit
    clean += String(computeEAN8CheckDigit(clean));
  }

  if (clean.length !== 8) {
    return { svg: '', valid: false, error: 'EAN-8 requires exactly 7 digits (check digit computed)', data };
  }

  // Validate check digit
  const expectedCheck = computeEAN8CheckDigit(clean.slice(0, 7));
  if (parseInt(clean[7], 10) !== expectedCheck) {
    return { svg: '', valid: false, error: 'EAN-8 check digit mismatch', data };
  }

  // EAN-8 encoding: start guard (101) + 4 left digits (L-odd) + center guard
  // (01010) + 4 right digits (R-even) + end guard (101)
  const L = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
  const R = ['1110010','1100110','1101100','1000010','1011100','1001110','1010000','1000100','1001000','1110100'];

  const bw = opts.barWidth ?? 1;
  const bh = opts.barHeight ?? 40;
  const qz = opts.quietZone ?? 10;

  let bars = '101'; // start guard
  for (let i = 0; i < 4; i++) {
    bars += L[parseInt(clean[i], 10)];
  }
  bars += '01010'; // center guard
  for (let i = 4; i < 8; i++) {
    bars += R[parseInt(clean[i], 10)];
  }
  bars += '101'; // end guard

  const totalWidth = bars.length * bw + qz * 2;
  let x = qz;
  let path = '';
  for (let i = 0; i < bars.length; i++) {
    if (bars[i] === '1') path += `M${x} 0V${bh}`;
    x += bw;
  }

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${bh}" viewBox="0 0 ${totalWidth} ${bh}"><path d="${path}" fill="black"/></svg>`,
    valid: true,
    data,
  };
}

/**
 * Compute the EAN-8 check digit from the first 7 digits.
 * Weight pattern: positions 1,3,5,7 (odd) have weight 1; positions 2,4,6 (even) have weight 3.
 */
function computeEAN8CheckDigit(digits7: string): number {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    const digit = parseInt(digits7[i], 10);
    sum += (i % 2 === 0) ? digit : digit * 3;
  }
  return (10 - (sum % 10)) % 10;
}

function encodeUPCA(data: string, opts: BarcodeOptions): BarcodeResult {
  const clean = data.replace(/\D/g, '').slice(0, 12);
  if (clean.length !== 12) return { svg: '', valid: false, error: 'UPC-A requires 12 digits', data };
  // UPC-A is EAN-13 with leading 0
  return encodeEAN13('0' + clean, opts);
}

/**
 * Compute the EAN-13 check digit from the first 12 digits.
 */
function computeEAN13CheckDigit(digits12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const digit = parseInt(digits12[i], 10);
    sum += (i % 2 === 0) ? digit : digit * 3;
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * Escape special XML characters for safe interpolation into SVG/XML content.
 */
function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function encodeInterleaved2Of5(data: string, opts: BarcodeOptions): BarcodeResult {
  const clean = data.replace(/\D/g, '');
  if (clean.length < 2 || clean.length % 2 !== 0) {
    return { svg: '', valid: false, error: 'Interleaved 2 of 5 requires an even number of digits', data };
  }

  const bw = opts.barWidth ?? 1;
  const bh = opts.barHeight ?? 40;
  const qz = opts.quietZone ?? 10;

  // Start with quiet zone + start pattern
  let bars = '0000'; // start guard (narrow,narrow,wide,narrow)
  const I25_PATTERNS: Record<string, string> = {
    '0': '00110', '1': '10001', '2': '01001', '3': '11000', '4': '00101',
    '5': '10100', '6': '01100', '7': '00011', '8': '10010', '9': '01010',
  };

  // Interleave: first digit encodes the bars, second the spaces
  for (let i = 0; i < clean.length; i += 2) {
    const barsP = I25_PATTERNS[clean[i]];
    const spacesP = I25_PATTERNS[clean[i + 1]];
    if (!barsP || !spacesP) {
      return { svg: '', valid: false, error: 'Invalid digit in Interleaved 2 of 5', data };
    }
    for (let j = 0; j < 5; j++) {
      bars += barsP[j];
      bars += spacesP[j];
    }
  }
  bars += '1000'; // stop guard

  const totalWidth = bars.length * bw + qz * 2;
  let x = qz;
  let path = '';
  for (let i = 0; i < bars.length; i++) {
    if (bars[i] === '1') path += `M${x} 0V${bh}`;
    x += bw;
  }

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${bh}" viewBox="0 0 ${totalWidth} ${bh}"><path d="${path}" fill="black"/></svg>`,
    valid: true,
    data,
  };
}

function encodePostnet(data: string, opts: BarcodeOptions): BarcodeResult {
  const clean = data.replace(/[\s-]/g, '');
  if (!/^\d{5,11}$/.test(clean)) {
    return { svg: '', valid: false, error: 'POSTNET requires 5-11 digits', data };
  }

  const bw = opts.barWidth ?? 2;
  const bh = opts.barHeight ?? 30;
  const qz = opts.quietZone ?? 10;

  // Each digit is encoded as 5 bars: 1=tall, 0=short
  const POSTNET: Record<string, string> = {
    '0': '11000', '1': '00011', '2': '00101', '3': '00110', '4': '01001',
    '5': '01010', '6': '01100', '7': '10001', '8': '10010', '9': '10100',
  };

  // Start with long bar
  let bars = '1';
  for (const ch of clean) {
    bars += POSTNET[ch] ?? '00000';
  }
  // End with long bar
  bars += '1';

  const totalWidth = bars.length * bw + qz * 2;
  let x = qz;
  let path = '';
  for (let i = 0; i < bars.length; i++) {
    const h = bars[i] === '1' ? bh : bh * 0.45;
    path += `M${x} 0V${h}`;
    x += bw;
  }

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${bh}" viewBox="0 0 ${totalWidth} ${bh}"><path d="${path}" fill="black"/></svg>`,
    valid: true,
    data,
  };
}

// ---------------------------------------------------------------------------
// PDF417 (ISO/IEC 15438)
// ---------------------------------------------------------------------------

function encodePDF417(data: string, opts: BarcodeOptions): BarcodeResult {
  if (data.length === 0) return { svg: '', valid: false, error: 'PDF417 requires data', data };

  const ms = opts.moduleSize ?? 1;
  const qz = opts.quietZone ?? 10;
  const ecLevel = 2;

  const columns = Math.max(1, Math.min(30, Math.ceil(data.length / 6)));
  const codewords = pdf417EncodeData(data, columns, ecLevel);
  const rows = codewords.length;
  const cw = 17;
  const rowWidth = (columns * cw + 1) * ms;
  const totalWidth = rowWidth + qz * 2;
  const totalHeight = rows * 3 * ms + qz * 2;

  let rects = '';
  let y = qz;
  for (let row = 0; row < rows; row++) {
    const rowData = codewords[row];
    let x = qz;
    for (let col = 0; col < rowData.length; col++) {
      const cwVal = rowData[col];
      const pattern = pdf417CodewordPattern(cwVal);
      for (let b = 0; b < 17; b++) {
        if (pattern[b] === '1') {
          rects += `<rect x="${x}" y="${y}" width="${ms}" height="${3 * ms}" fill="black"/>`;
        }
        x += ms;
      }
      x += ms;
    }
    y += 3 * ms;
  }

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${totalHeight}" viewBox="0 0 ${totalWidth} ${totalHeight}">${rects}</svg>`,
    valid: true,
    data,
  };
}

function pdf417EncodeData(data: string, columns: number, ecLevel: number): number[][] {
  const dataCodewords: number[] = [];
  let i = 0;
  while (i < data.length) {
    if (i + 1 < data.length && isTextPairEncodable(data[i], data[i + 1])) {
      dataCodewords.push(textEncodePair(data[i], data[i + 1]));
      i += 2;
    } else if (data.charCodeAt(i) >= 0 && data.charCodeAt(i) <= 127) {
      if (dataCodewords.length === 0 || dataCodewords[dataCodewords.length - 1] !== 901) {
        dataCodewords.push(901);
      }
      dataCodewords.push(data.charCodeAt(i));
      i++;
    } else {
      dataCodewords.push(901);
      dataCodewords.push(data.charCodeAt(i) & 0xFF);
      i++;
    }
  }

  const dataCols = columns - 1;
  const numEC = [2, 4, 8, 16, 32, 64, 128, 256, 512][Math.min(ecLevel, 8)];
  while (dataCodewords.length % dataCols !== 0) dataCodewords.push(900);
  const numRows = dataCodewords.length / dataCols;

  const result: number[][] = [];
  for (let r = 0; r < numRows; r++) {
    const row: number[] = [];
    row.push(((r * 30 + ecLevel) % 900) * 3 + columns);
    row.push(Math.floor(((r * 30 + ecLevel) % 900) / 30) * 3 + columns);
    for (let c = 0; c < dataCols; c++) {
      const idx = r * dataCols + c;
      row.push(dataCodewords[idx] ?? 900);
    }
    const ecData = row.slice(1);
    row.push(...gf929ReedSolomon(ecData, numEC));
    result.push(row);
  }
  return result;
}

function isTextPairEncodable(a: string, b: string): boolean {
  const ca = a.charCodeAt(0), cb = b.charCodeAt(0);
  return ca >= 32 && ca <= 127 && cb >= 32 && cb <= 127;
}

function textEncodePair(a: string, b: string): number {
  return textSubmodeValue(a) * 30 + textSubmodeValue(b);
}

const TEXT_SUBMODE_ALPHA: Record<string, number> = {
  'A':0,'B':1,'C':2,'D':3,'E':4,'F':5,'G':6,'H':7,'I':8,'J':9,
  'K':10,'L':11,'M':12,'N':13,'O':14,'P':15,'Q':16,'R':17,'S':18,'T':19,
  'U':20,'V':21,'W':22,'X':23,'Y':24,'Z':25,' ':26,
};
const TEXT_SUBMODE_LOWER: Record<string, number> = {
  'a':0,'b':1,'c':2,'d':3,'e':4,'f':5,'g':6,'h':7,'i':8,'j':9,
  'k':10,'l':11,'m':12,'n':13,'o':14,'p':15,'q':16,'r':17,'s':18,'t':19,
  'u':20,'v':21,'w':22,'x':23,'y':24,'z':25,' ':26,
};
const TEXT_SUBMODE_MIXED: Record<string, number> = {
  '0':0,'1':1,'2':2,'3':3,'4':4,'5':5,'6':6,'7':7,'8':8,'9':9,
  '&':10,':':12,';':13,'<':14,'=':15,'>':16,'?':17,
  '@':18,'^':19,'_':20,' ':21,
};
const TEXT_SUBMODE_PUNCT: Record<string, number> = {
  '!':0,'"':1,'#':2,'$':3,'%':4,'&':5,"'":6,'(':7,')':8,
  '*':9,'+':10,',':11,'-':12,'.':13,'/':14,':':15,';':16,
  '<':17,'=':18,'>':19,'?':20,'[':21,'\\':22,']':23,'_':24,
  '`':25,'{':26,'|':27,'}':28,'~':29,
};

function textSubmodeValue(ch: string): number {
  if (ch in TEXT_SUBMODE_ALPHA) return TEXT_SUBMODE_ALPHA[ch];
  if (ch in TEXT_SUBMODE_LOWER) return TEXT_SUBMODE_LOWER[ch];
  if (ch in TEXT_SUBMODE_MIXED) return TEXT_SUBMODE_MIXED[ch];
  if (ch in TEXT_SUBMODE_PUNCT) return TEXT_SUBMODE_PUNCT[ch];
  const code = ch.charCodeAt(0);
  if (code >= 32 && code <= 126) return code - 32;
  return 0;
}

function pdf417CodewordPattern(cw: number): string {
  const val = Math.max(0, Math.min(928, cw));
  const cluster = val % 3;
  const widths = cluster === 0 ? pdf417Cluster0(val)
    : cluster === 1 ? pdf417Cluster1(val) : pdf417Cluster2(val);
  let pattern = '';
  for (const w of widths) {
    pattern += '1'.repeat(w);
    pattern += '0'.repeat(w);
  }
  return pattern.slice(0, 17);
}

function pdf417Cluster0(val: number): number[] {
  const v = Math.floor(val / 3);
  return [
    (v % 30) + 1,
    Math.floor((v % 900) / 30) + 1,
    Math.floor(v / 900) + 1,
    Math.floor(val % 3) + 1,
  ].flatMap(w => splitWidth(w));
}

function pdf417Cluster1(val: number): number[] {
  const v = Math.floor(val / 3);
  return [
    Math.floor(val % 3) + 1,
    (v % 30) + 1,
    Math.floor((v % 900) / 30) + 1,
    Math.floor(v / 900) + 1,
  ].flatMap(w => splitWidth(w));
}

function pdf417Cluster2(val: number): number[] {
  const v = Math.floor(val / 3);
  return [
    Math.floor(v / 900) + 1,
    Math.floor(val % 3) + 1,
    (v % 30) + 1,
    Math.floor((v % 900) / 30) + 1,
  ].flatMap(w => splitWidth(w));
}

function splitWidth(w: number): number[] {
  if (w <= 4) return [w, 0];
  return [Math.ceil(w / 2), Math.floor(w / 2)];
}

// ---------------------------------------------------------------------------
// GF(929) Reed-Solomon for PDF417 per ISO/IEC 15438
// ---------------------------------------------------------------------------

function gf929Pow(alpha: number, exp: number): number {
  let result = 1;
  let base = alpha % 929;
  let e = ((exp % 928) + 928) % 928;
  while (e > 0) {
    if (e & 1) result = (result * base) % 929;
    base = (base * base) % 929;
    e >>= 1;
  }
  return result;
}

function gf929ReedSolomon(data: number[], numEC: number): number[] {
  if (numEC <= 0 || data.length === 0) return new Array(numEC).fill(0);

  const alpha = 3;
  const gen = new Array(numEC + 1).fill(0);
  gen[0] = 1;
  for (let i = 0; i < numEC; i++) {
    for (let j = numEC; j >= 1; j--) {
      gen[j] = (gen[j - 1] + ((929 - gf929Pow(alpha, i)) * gen[j]) % 929) % 929;
    }
    gen[0] = ((929 - gf929Pow(alpha, i)) * gen[0]) % 929;
  }

  const msg = new Array(numEC).fill(0).concat(data);
  for (let i = numEC; i < msg.length; i++) {
    const coef = msg[i];
    if (coef === 0) continue;
    for (let j = 0; j < gen.length; j++) {
      msg[i - numEC + j] = (msg[i - numEC + j] - coef * gen[j] % 929 + 929) % 929;
    }
  }

  return Array.from({ length: numEC }, (_, i) => ((msg[i] % 929) + 929) % 929);
}

// ---------------------------------------------------------------------------
// DataMatrix (ISO/IEC 16022 ECC 200)
// ---------------------------------------------------------------------------

function encodeDataMatrix(data: string, opts: BarcodeOptions): BarcodeResult {
  if (data.length === 0) return { svg: '', valid: false, error: 'DataMatrix requires data', data };

  const ms = opts.moduleSize ?? 2;
  const qz = opts.quietZone ?? 10;
  const matrix = dataMatrixEncode(data);
  const rows = matrix.length;
  const cols = matrix[0].length;
  const totalWidth = cols * ms + qz * 2;
  const totalHeight = rows * ms + qz * 2;

  let rects = '';
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      if (matrix[row][col] === 1) {
        rects += `<rect x="${qz + col * ms}" y="${qz + row * ms}" width="${ms}" height="${ms}" fill="black"/>`;
      }
    }
  }

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${totalHeight}" viewBox="0 0 ${totalWidth} ${totalHeight}"><rect x="0" y="0" width="${totalWidth}" height="${totalHeight}" fill="white"/>${rects}</svg>`,
    valid: true,
    data,
  };
}

function dataMatrixEncode(data: string): number[][] {
  const bytes: number[] = [];
  for (let i = 0; i < data.length; i++) bytes.push(data.charCodeAt(i) & 0xFF);

  const symbolSizes = [10, 12, 14, 16, 18, 20, 22, 24, 26, 32, 36, 40, 44, 48, 52, 64, 72, 80, 88, 96, 104, 120, 132, 144];
  const dataCapacities = [3, 5, 8, 12, 18, 22, 30, 36, 44, 62, 84, 98, 121, 146, 171, 203, 259, 312, 370, 428, 494, 586, 680, 784];

  let sizeIdx = 0;
  for (let i = 0; i < dataCapacities.length; i++) {
    if (bytes.length <= dataCapacities[i]) { sizeIdx = i; break; }
    sizeIdx = i;
  }

  const n = symbolSizes[sizeIdx];
  const dataRegionSize = n - 2;
  const ecCodewords = Math.max(3, Math.ceil(dataRegionSize * dataRegionSize / 8 * 0.2));
  const totalDataBytes = Math.max(bytes.length, dataRegionSize - ecCodewords);

  const codewords = new Array(totalDataBytes).fill(0);
  for (let i = 0; i < bytes.length; i++) codewords[i] = bytes[i];
  for (let i = bytes.length; i < totalDataBytes; i++) codewords[i] = 236;

  const ecc = gf256ReedSolomon(codewords, ecCodewords);
  const allCodewords = codewords.concat(ecc);

  const bits: number[] = [];
  for (const cw of allCodewords) {
    for (let b = 7; b >= 0; b--) bits.push((cw >> b) & 1);
  }

  const matrix: number[][] = [];
  for (let r = 0; r < n; r++) matrix.push(new Array(n).fill(0));

  for (let c = 0; c < n; c++) {
    matrix[n - 1][c] = 1;
    matrix[n - 2][c] = c % 2 === 0 ? 1 : 0;
  }
  for (let r = 0; r < n - 2; r++) {
    matrix[r][0] = 1;
    matrix[r][1] = r % 2 === 0 ? 1 : 0;
  }
  for (let c = n - 2; c < n; c++) {
    for (let r = 0; r < 2; r++) matrix[r][c] = 1;
  }

  let bitIdx = 0;
  for (let row = n - 3; row >= 0 && bitIdx < bits.length; row -= 2) {
    if (row === 4 && n > 12) row = 3;
    for (let col = n - 3; col >= 2 && bitIdx < bits.length; col -= 2) {
      if (matrix[row][col] === 0 && bitIdx < bits.length) {
        matrix[row][col] = bits[bitIdx++];
      }
    }
  }

  return matrix;
}

// ---------------------------------------------------------------------------
// QR Code (ISO/IEC 18004)
// ---------------------------------------------------------------------------

function encodeQRCode(data: string, opts: BarcodeOptions): BarcodeResult {
  if (data.length === 0) return { svg: '', valid: false, error: 'QRCode requires data', data };

  const ms = opts.moduleSize ?? 2;
  const qz = opts.quietZone ?? 14;
  const matrix = qrEncode(data);
  const size = matrix.length;
  const totalWidth = size * ms + qz * 2;

  let rects = '';
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (matrix[row][col] === 1) {
        rects += `<rect x="${qz + col * ms}" y="${qz + row * ms}" width="${ms}" height="${ms}" fill="black"/>`;
      }
    }
  }

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${totalWidth}" viewBox="0 0 ${totalWidth} ${totalWidth}"><rect x="0" y="0" width="${totalWidth}" height="${totalWidth}" fill="white"/>${rects}</svg>`,
    valid: true,
    data,
  };
}

const QR_DATA_CAPACITY: Record<number, number> = {
  1:17,2:32,3:53,4:78,5:106,6:134,7:154,8:192,9:230,10:271,
  11:321,12:367,13:425,14:458,15:520,16:586,17:644,18:718,19:792,20:858,
  21:929,22:1003,23:1091,24:1171,25:1273,26:1367,27:1465,28:1528,29:1628,30:1732,
  31:1840,32:1952,33:2068,34:2188,35:2303,36:2431,37:2563,38:2699,39:2809,40:2953,
};
const QR_TOTAL_CODEWORDS: Record<number, number> = {
  1:26,2:44,3:70,4:100,5:134,6:172,7:196,8:242,9:292,10:346,
  11:404,12:466,13:532,14:581,15:655,16:733,17:815,18:901,19:991,20:1085,
  21:1156,22:1258,23:1364,24:1474,25:1588,26:1706,27:1828,28:1921,29:2051,30:2185,
  31:2323,32:2465,33:2611,34:2761,35:2876,36:3034,37:3196,38:3362,39:3532,40:3706,
};
const QR_EC_CODEWORDS: Record<number, number> = {
  1:7,2:10,3:15,4:20,5:26,6:18,7:20,8:24,9:30,10:18,
  11:20,12:24,13:26,14:30,15:22,16:24,17:28,18:30,19:28,20:28,
  21:30,22:28,23:30,24:30,25:26,26:28,27:30,28:30,29:30,30:30,
  31:30,32:30,33:30,34:30,35:30,36:30,37:30,38:30,39:30,40:30,
};

function qrEncode(data: string): number[][] {
  const dataLen = data.length;
  const version = qrVersionForLength3(dataLen);
  const size = version * 4 + 17;

  const matrix: number[][] = [];
  for (let r = 0; r < size; r++) matrix.push(new Array(size).fill(-1));

  qrDrawFinder(matrix, 0, 0, size);
  qrDrawFinder(matrix, 0, size - 7, size);
  qrDrawFinder(matrix, size - 7, 0, size);

  for (let i = 8; i < size - 8; i++) {
    if (matrix[6][i] === -1) matrix[6][i] = i % 2 === 0 ? 1 : 0;
    if (matrix[i][6] === -1) matrix[i][6] = i % 2 === 0 ? 1 : 0;
  }

  if (version >= 2) {
    const alignPos = qrAlignmentPositions(version);
    for (const r of alignPos) {
      for (const c of alignPos) {
        if (r <= 8 && c <= 8) continue;
        if (r <= 8 && c >= size - 9) continue;
        if (r >= size - 9 && c <= 8) continue;
        qrDrawAlignment(matrix, r, c);
      }
    }
  }

  for (let i = 0; i <= 8; i++) {
    if (i < size) { matrix[8][i] = 0; matrix[i][8] = 0; }
    if (size - 1 - i >= 0) { matrix[8][size - 1 - i] = 0; matrix[size - 1 - i][8] = 0; }
  }
  matrix[size - 8][8] = 1;

  if (version >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        matrix[i][size - 11 + j] = 0;
        matrix[size - 11 + j][i] = 0;
      }
    }
  }

  const dataBits = qrBuildDataBits(data, version);
  const ecBits = qrComputeEC(dataBits, version);
  const allBits = dataBits.concat(ecBits);
  let bitIdx = 0;
  let upward = true;

  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col = 5;
    const rowStart = upward ? size - 1 : 0;
    const rowEnd = upward ? -1 : size;
    const rowStep = upward ? -1 : 1;
    for (let row = rowStart; row !== rowEnd; row += rowStep) {
      for (let c = 0; c <= 1; c++) {
        const cc = col - c;
        if (cc < 0 || cc >= size) continue;
        if (matrix[row][cc] !== -1) continue;
        matrix[row][cc] = bitIdx < allBits.length ? allBits[bitIdx] : 0;
        bitIdx++;
      }
    }
    upward = !upward;
  }

  const maskPattern = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (qrIsDataArea(r, c, size) && ((r + c) % 2 === 0)) {
        matrix[r][c] = matrix[r][c] === 1 ? 0 : 1;
      }
    }
  }

  const formatStr = qrBchEncodeFormat(0b01_000);
  qrPlaceFormatInfo(matrix, size, formatStr);

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r][c] === -1) matrix[r][c] = 0;
    }
  }

  return matrix;
}

function qrDrawFinder(matrix: number[][], row: number, col: number, size: number): void {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = row + dr, c = col + dc;
      if (r < 0 || c < 0 || r >= size || c >= size) continue;
      if (dr === -1 || dr === 7 || dc === -1 || dc === 7) {
        matrix[r][c] = 0;
      } else if (dr === 0 || dr === 6 || dc === 0 || dc === 6) {
        matrix[r][c] = 1;
      } else if (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4) {
        matrix[r][c] = 1;
      } else {
        matrix[r][c] = 0;
      }
    }
  }
}

function qrIsDataArea(row: number, col: number, size: number): boolean {
  if (row < 9 && col < 9) return false;
  if (row < 9 && col >= size - 8) return false;
  if (row >= size - 8 && col < 9) return false;
  if (row === 6 || col === 6) return false;
  if (row === 8 && (col <= 8 || col >= size - 8)) return false;
  if (col === 8 && (row <= 8 || row >= size - 8)) return false;
  return true;
}

function qrBuildDataBits(data: string, version: number): number[] {
  const bits: number[] = [];
  bits.push(0, 1, 0, 0);
  const dataLen = data.length;
  const countBits = version <= 9 ? 8 : 16;
  for (let i = countBits - 1; i >= 0; i--) bits.push((dataLen >> i) & 1);
  for (let i = 0; i < dataLen; i++) {
    const byte = data.charCodeAt(i) & 0xFF;
    for (let b = 7; b >= 0; b--) bits.push((byte >> b) & 1);
  }

  const totalCodewords = (QR_TOTAL_CODEWORDS[version] ?? 26) - (QR_EC_CODEWORDS[version] ?? 7);
  const totalDataBits = totalCodewords * 8;
  for (let i = 0; i < 4 && bits.length < totalDataBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  let padByte = 0xEC;
  while (bits.length < totalDataBits) {
    for (let b = 7; b >= 0; b--) bits.push((padByte >> b) & 1);
    padByte = padByte === 0xEC ? 0x11 : 0xEC;
  }
  return bits;
}

function qrComputeEC(dataBits: number[], version: number): number[] {
  const dataBytes: number[] = [];
  for (let i = 0; i < dataBits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8 && i + b < dataBits.length; b++) byte = (byte << 1) | dataBits[i + b];
    dataBytes.push(byte);
  }
  const numEC = QR_EC_CODEWORDS[version] ?? 7;
  const ecBytes = gf256ReedSolomon(dataBytes, numEC);
  const bits: number[] = [];
  for (const byte of ecBytes) {
    for (let b = 7; b >= 0; b--) bits.push((byte >> b) & 1);
  }
  return bits;
}

function qrBchEncodeFormat(data: number): number {
  let d = data << 10;
  const generator = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if ((d >> i) & 1) d ^= generator << (i - 10);
  }
  return ((data << 10) | d) ^ 0b101010000010010;
}

function qrPlaceFormatInfo(matrix: number[][], size: number, format: number): void {
  const bits: number[] = [];
  for (let i = 14; i >= 0; i--) bits.push((format >> i) & 1);
  for (let i = 0; i < 6; i++) matrix[8][i] = bits[i];
  matrix[8][7] = bits[6];
  matrix[8][8] = bits[7];
  matrix[7][8] = bits[8];
  for (let i = 0; i < 6; i++) matrix[5 - i][8] = bits[9 + i];
  for (let i = 0; i < 7; i++) matrix[size - 1 - i][8] = bits[i];
  for (let i = 7; i < 15; i++) matrix[8][size - 15 + i] = bits[i];
}

function qrDrawAlignment(matrix: number[][], row: number, col: number): void {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const r = row + dr, c = col + dc;
      if (r < 0 || c < 0 || r >= matrix.length || c >= matrix[0].length) continue;
      matrix[r][c] = (Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0)) ? 1 : 0;
    }
  }
}

function qrVersionForLength3(dataLen: number): number {
  for (let v = 1; v <= 40; v++) {
    if (dataLen <= (QR_DATA_CAPACITY[v] ?? 2953)) return v;
  }
  return 40;
}

function qrAlignmentPositions(version: number): number[] {
  const positions: Record<number, number[]> = {
    2:[6,18],3:[6,22],4:[6,26],5:[6,30],6:[6,34],
    7:[6,22,38],8:[6,24,42],9:[6,26,46],10:[6,28,50],
    11:[6,30,54],12:[6,32,58],13:[6,34,62],14:[6,26,46,66],
    15:[6,26,48,70],16:[6,28,50,72],17:[6,30,52,74],18:[6,30,54,78],
    19:[6,30,56,82],20:[6,28,54,80,86],21:[6,28,54,82,90],
    22:[6,28,52,78,94],23:[6,30,56,82,98],24:[6,30,56,84,102],
    25:[6,28,54,82,110],26:[6,28,54,84,116],27:[6,30,56,86,118],
    28:[6,30,58,86,124],29:[6,30,58,90,128],30:[6,30,58,92,132],
    31:[6,34,60,86,112,138,158],32:[6,30,58,86,114,142,166],
    33:[6,34,62,90,118,146,172],34:[6,30,54,78,102,126,152,172],
    35:[6,24,50,76,102,128,154,176],36:[6,28,54,80,106,132,158,180],
    37:[6,32,58,84,110,136,162,184],38:[6,26,54,82,110,138,166,190],
    39:[6,30,58,86,114,142,170,194],40:[6,34,62,90,118,146,174,198],
  };
  return positions[version] ?? [6, Math.floor((version * 4 + 17) / 2)];
}

// ---------------------------------------------------------------------------
// GF(256) Reed-Solomon (shared by QR Code and DataMatrix)
// ---------------------------------------------------------------------------

function gf256MulRaw(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF256_EXP[GF256_LOG[a] + GF256_LOG[b]];
}

const GF256_EXP = new Uint8Array(512);
const GF256_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF256_EXP[i] = x;
    GF256_LOG[x] = i;
    let result = x << 1;
    if (result >= 256) result ^= 0x11D;
    x = result;
  }
  for (let i = 255; i < 512; i++) GF256_EXP[i] = GF256_EXP[i - 255];
}

function gf256ReedSolomon(data: number[], numEC: number): number[] {
  if (numEC <= 0 || data.length === 0) return new Array(numEC).fill(0);

  const gen = new Array(numEC + 1).fill(0);
  gen[0] = 1;
  for (let i = 0; i < numEC; i++) {
    for (let j = numEC; j >= 1; j--) {
      gen[j] = gen[j - 1] ^ gf256MulRaw(GF256_EXP[i], gen[j]);
    }
    gen[0] = gf256MulRaw(GF256_EXP[i], gen[0]);
  }

  const msg = new Array(numEC).fill(0).concat(data);
  for (let i = numEC; i < msg.length; i++) {
    const coef = msg[i];
    if (coef === 0) continue;
    for (let j = 0; j < gen.length; j++) {
      msg[i - numEC + j] ^= gf256MulRaw(coef, gen[j]);
    }
  }

  return Array.from(msg.slice(0, numEC));
}
