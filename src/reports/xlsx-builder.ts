import { zipSync, strToU8 } from 'fflate';

export type ExcelCellValue = string | number | boolean | null | undefined;

export interface XlsxSheetInput {
  name: string;
  headers: string[];
  rows: ExcelCellValue[][];
}

const FORMULA_PREFIX = /^[\s\t\r\n]*[=+\-@]|^[\t\r]/;
const FORBIDDEN_SHEET_CHARS = /[\\/?*[\]:]/g;

function stripControlChars(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f)
    ) {
      continue;
    }
    out += text[i];
  }
  return out;
}

/**
 * Neutralizes spreadsheet formula injection (CSV/XLSX `=`, `+`, `-`, `@`, tab, CR)
 * and strips XML-invalid control characters.
 */
export function sanitizeExcelCell(value: unknown): string | number | boolean | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) {
    return '[REDACTED_BINARY]';
  }
  const raw = stripControlChars(typeof value === 'string' ? value : JSON.stringify(value));
  if (FORMULA_PREFIX.test(raw)) {
    return `'${raw}`;
  }
  return raw;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function columnLetters(indexZeroBased: number): string {
  let n = indexZeroBased + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

function normalizeSheetName(raw: string, used: Set<string>): string {
  const cleaned =
    raw
      .replace(FORBIDDEN_SHEET_CHARS, ' ')
      .replace(/^'+|'+$/g, '')
      .trim()
      .slice(0, 31) || 'Sheet';
  let candidate = cleaned;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    const tag = `_${suffix}`;
    candidate = `${cleaned.slice(0, Math.max(1, 31 - tag.length))}${tag}`;
    suffix += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function renderCellXml(ref: string, raw: ExcelCellValue, isHeader: boolean): string {
  const styleAttr = isHeader ? ' s="1"' : '';
  if (raw === null || raw === undefined) {
    return `<c r="${ref}"${styleAttr}/>`;
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return `<c r="${ref}"${styleAttr}/>`;
    }
    return `<c r="${ref}"${styleAttr} t="n"><v>${raw}</v></c>`;
  }
  if (typeof raw === 'boolean') {
    return `<c r="${ref}"${styleAttr} t="b"><v>${raw ? 1 : 0}</v></c>`;
  }
  const safeText = sanitizeExcelCell(raw);
  const textStr = safeText === null ? '' : String(safeText);
  return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${escapeXml(textStr)}</t></is></c>`;
}

function renderWorksheetXml(sheet: XlsxSheetInput): string {
  const allRows: Array<{ cells: ExcelCellValue[]; isHeader: boolean }> = [
    { cells: sheet.headers, isHeader: true },
    ...sheet.rows.map((cells) => ({ cells, isHeader: false })),
  ];
  const rowXml = allRows
    .map((row, rowIdx) => {
      const rowNum = rowIdx + 1;
      const cellsXml = row.cells
        .map((cell, colIdx) =>
          renderCellXml(`${columnLetters(colIdx)}${rowNum}`, cell, row.isHeader),
        )
        .join('');
      return `<row r="${rowNum}">${cellsXml}</row>`;
    })
    .join('');

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${rowXml}</sheetData>` +
    '</worksheet>'
  );
}

/**
 * Generates an OOXML `.xlsx` workbook buffer using MIT-licensed `fflate`
 * compression with zero high-severity transitive dependencies.
 */
export function buildXlsxWorkbook(sheets: XlsxSheetInput[]): Buffer {
  const normalizedSheets =
    sheets.length > 0 ? sheets : [{ name: 'Summary', headers: ['Info'], rows: [['No data']] }];
  const usedNames = new Set<string>();
  const resolved = normalizedSheets.map((s) => ({
    ...s,
    name: normalizeSheetName(s.name, usedNames),
  }));

  const files: Record<string, Uint8Array> = {};

  const sheetOverrides = resolved
    .map(
      (_, idx) =>
        `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join('');

  files['[Content_Types].xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheetOverrides +
      '</Types>',
  );

  files['_rels/.rels'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>',
  );

  const sheetTags = resolved
    .map(
      (s, idx) => `<sheet name="${escapeXml(s.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`,
    )
    .join('');

  files['xl/workbook.xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets>${sheetTags}</sheets>` +
      '</workbook>',
  );

  const wbRels = [
    ...resolved.map(
      (_, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`,
    ),
    `<Relationship Id="rId${resolved.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
  ].join('');

  files['xl/_rels/workbook.xml.rels'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      wbRels +
      '</Relationships>',
  );

  files['xl/styles.xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="2">' +
      '<font><sz val="11"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="11"/><name val="Calibri"/></font>' +
      '</fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
      '</cellXfs>' +
      '</styleSheet>',
  );

  resolved.forEach((sheet, idx) => {
    files[`xl/worksheets/sheet${idx + 1}.xml`] = strToU8(renderWorksheetXml(sheet));
  });

  return Buffer.from(zipSync(files, { level: 6 }));
}
