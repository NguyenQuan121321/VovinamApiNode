import { strFromU8, unzipSync } from 'fflate';
import { buildXlsxWorkbook, sanitizeExcelCell } from './xlsx-builder';

describe('xlsx-builder', () => {
  it('neutralizes formula injection (including leading whitespace) and binary values', () => {
    expect(sanitizeExcelCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(sanitizeExcelCell(' =SUM(A1:A2)')).toBe("' =SUM(A1:A2)");
    expect(sanitizeExcelCell('\n+1234')).toBe("'\n+1234");
    expect(sanitizeExcelCell('+1234')).toBe("'+1234");
    expect(sanitizeExcelCell('-cmd')).toBe("'-cmd");
    expect(sanitizeExcelCell('@HYPERLINK("x")')).toBe('\'@HYPERLINK("x")');
    expect(sanitizeExcelCell('\t123')).toBe("'\t123");
    expect(sanitizeExcelCell(Buffer.from('secret'))).toBe('[REDACTED_BINARY]');
    expect(sanitizeExcelCell(420000)).toBe(420000);
    expect(sanitizeExcelCell(true)).toBe(true);
    expect(sanitizeExcelCell(null)).toBeNull();
  });

  it('builds a valid OOXML zip archive with deduplicated sanitized sheet names', () => {
    const buffer = buildXlsxWorkbook([
      {
        name: 'Summary/Data:1',
        headers: ['Key', 'Value'],
        rows: [
          ['Title', '=cmd()'],
          ['Count', 5],
          ['Active', true],
        ],
      },
      {
        name: 'Summary/Data:1',
        headers: ['ColA'],
        rows: [['Safe & <Xml> "Quote"']],
      },
    ]);

    expect(buffer.subarray(0, 2).toString('utf8')).toBe('PK');
    const files = unzipSync(new Uint8Array(buffer));
    expect(Object.keys(files)).toEqual(
      expect.arrayContaining([
        '[Content_Types].xml',
        '_rels/.rels',
        'xl/workbook.xml',
        'xl/_rels/workbook.xml.rels',
        'xl/styles.xml',
        'xl/worksheets/sheet1.xml',
        'xl/worksheets/sheet2.xml',
      ]),
    );
    const wb = strFromU8(files['xl/workbook.xml']!);
    expect(wb).toContain('Summary Data 1');
    expect(wb).toContain('Summary Data 1_2');
    const sheet1 = strFromU8(files['xl/worksheets/sheet1.xml']!);
    expect(sheet1).toContain('&apos;=cmd()');
    expect(sheet1).toContain('<v>5</v>');
  });
});
