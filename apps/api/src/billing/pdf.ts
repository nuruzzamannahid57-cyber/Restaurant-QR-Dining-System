import { stripControlCharacters } from '../common/text';

/**
 * A deliberately small PDF writer for the e-bill.
 *
 * It emits a single-page PDF with Helvetica text and no compression, which is
 * enough for a receipt and keeps the dependency footprint at zero. The important
 * part is `escapePdfText`: a dish name is customer-influenced data that ends up in
 * a content stream, and an unescaped `)` would let it close the string and inject
 * operators. Control characters are stripped for the same reason.
 */
export interface BillPdfInput {
  readonly restaurantName: string;
  readonly billNumber: string;
  readonly tableLabel: string;
  readonly issuedAt: Date;
  readonly currency: string;
  readonly lines: ReadonlyArray<{
    name: string;
    quantity: number;
    unitPrice: string;
    lineTotal: string;
  }>;
  readonly subtotal: string;
  readonly vatPercent: string;
  readonly vatAmount: string;
  readonly serviceChargePercent: string;
  readonly serviceChargeAmount: string;
  readonly discountAmount: string;
  readonly total: string;
  readonly amountPaid: string;
  readonly footer?: string;
}

/** PDF string escaping plus control-character stripping. */
export function escapePdfText(value: string): string {
  return stripControlCharacters(String(value))
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/** WinAnsi-safe: anything outside Latin-1 is replaced rather than emitted raw. */
function toLatin1(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    out += code <= 0xff ? char : '?';
  }
  return out;
}

function line(text: string, x: number, y: number, size = 10): string {
  return `BT /F1 ${size} Tf ${x} ${y} Td (${escapePdfText(toLatin1(text))}) Tj ET`;
}

export function renderBillPdf(input: BillPdfInput): Buffer {
  const body: string[] = [];
  let y = 780;
  body.push(line(input.restaurantName, 50, y, 16));
  y -= 24;
  body.push(line(`Bill ${input.billNumber} · Table ${input.tableLabel}`, 50, y));
  y -= 14;
  body.push(
    line(`Issued ${input.issuedAt.toISOString().replace('T', ' ').slice(0, 19)} UTC`, 50, y),
  );
  y -= 24;

  for (const item of input.lines) {
    body.push(line(`${item.quantity} x ${item.name}`, 50, y));
    body.push(line(`${input.currency} ${item.lineTotal}`, 430, y));
    y -= 14;
    if (y < 160) break;
  }

  y -= 10;
  const rows: Array<[string, string]> = [
    ['Subtotal', input.subtotal],
    [`VAT (${input.vatPercent}%)`, input.vatAmount],
    [`Service charge (${input.serviceChargePercent}%)`, input.serviceChargeAmount],
    ['Discount', `-${input.discountAmount}`],
    ['Total', input.total],
    ['Paid', input.amountPaid],
  ];
  for (const [label, value] of rows) {
    body.push(line(label, 50, y));
    body.push(line(`${input.currency} ${value}`, 430, y));
    y -= 14;
  }

  if (input.footer) {
    y -= 10;
    body.push(line(input.footer, 50, y, 8));
  }

  const content = body.join('\n');
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });

  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'latin1');
}
