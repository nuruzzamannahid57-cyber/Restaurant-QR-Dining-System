import { crc32, csvCell, isFormulaLike, neutraliseCell, toCsv, toXlsx } from './export';

describe('export: formula injection', () => {
  it.each(['=cmd', '+1', '-2', '@SUM(A1)', '\ttab', '\rcr'])(
    'flags %p as something a spreadsheet would execute',
    (value) => {
      expect(isFormulaLike(value)).toBe(true);
      expect(neutraliseCell(value)).toBe(`'${value}`);
    },
  );

  it('leaves ordinary text and numbers alone', () => {
    expect(neutraliseCell('Biryani')).toBe('Biryani');
    expect(neutraliseCell('12.50')).toBe('12.50');
    expect(neutraliseCell(42)).toBe('42');
    expect(neutraliseCell(null)).toBe('');
    // A formula-looking value that only *contains* the characters is safe.
    expect(neutraliseCell('Chicken = spicy')).toBe('Chicken = spicy');
  });

  it('quotes, escapes and neutralises inside one CSV cell', () => {
    // No comma, quote or newline: the neutralised value needs no quoting.
    expect(csvCell("=cmd|'/c calc'!A0")).toBe("'=cmd|'/c calc'!A0");
    expect(csvCell('=1+1, and more')).toBe('"\'=1+1, and more"');
    expect(csvCell('He said "hi"')).toBe('"He said ""hi"""');
    expect(csvCell('plain')).toBe('plain');
  });

  it('writes a complete CSV where no cell starts a formula', () => {
    const csv = toCsv([
      {
        name: 'Top items',
        header: ['Item', 'Quantity'],
        rows: [['=HYPERLINK("http://evil")', 3]],
      },
    ]);
    expect(csv.startsWith('\uFEFFItem,Quantity\r\n')).toBe(true);
    expect(csv).toContain('"\'=HYPERLINK(""http://evil"")"');
    // The dangerous prefix never appears at the start of a field.
    expect(csv.split('\r\n')[1]).not.toMatch(/^=/);
  });
});

describe('export: xlsx writer', () => {
  it('computes a known CRC32', () => {
    // The canonical check value for "123456789".
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });

  it('produces a zip workbook that carries every sheet and neutralised text', () => {
    const buffer = toXlsx([
      { name: 'Daily', header: ['Date', 'Orders'], rows: [['2026-12-03', 12]] },
      { name: 'Top items', header: ['Item'], rows: [['=cmd|calc']] },
    ]);
    // Local file header magic — a real zip, not a renamed text file.
    expect(buffer.subarray(0, 4).toString('hex')).toBe('504b0304');
    const text = buffer.toString('utf8');
    expect(text).toContain('xl/worksheets/sheet1.xml');
    expect(text).toContain('xl/worksheets/sheet2.xml');
    expect(text).toContain('workbook.xml');
    // Inline strings, never formulas, and the same apostrophe prefix.
    // `'` is escaped as &apos; by the XML writer; the formula is inert either way.
    expect(text).toContain(
      '<c r="A2" t="inlineStr"><is><t xml:space="preserve">&apos;=cmd|calc</t></is></c>',
    );
    expect(text).not.toContain('<f>');
    expect(text).toContain('<c r="B2"><v>12</v></c>');
  });

  it('escapes XML metacharacters in sheet names and cells', () => {
    const text = toXlsx([{ name: 'A & B', header: ['<x>'], rows: [['a&b']] }]).toString('utf8');
    expect(text).toContain('A &amp; B');
    expect(text).toContain('&lt;x&gt;');
    expect(text).toContain('a&amp;b');
  });
});
