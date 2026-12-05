#!/usr/bin/env node
/**
 * Printable QR table cards.
 *
 *   npm --prefix tools/qr-cards install
 *   node tools/qr-cards/generate.mjs \
 *     --restaurant "BhojonDine" \
 *     --base-url https://order.example.com \
 *     --tables 1-24 \
 *     --wifi-ssid "BhojonDine-Guest" --wifi-password "welcome1234" \
 *     --out docs/table-cards/table-cards.pdf
 *
 * One A5 card per page: the restaurant name, the table number in large type, the
 * menu QR, a Wi-Fi QR, and the short domain **in plain text** underneath — because a
 * QR code that nobody can read is useless when the phone camera is the thing that
 * fails, and because the domain is the only piece of information a guest can act on
 * without a working scanner.
 *
 * The tokens are the caller's responsibility: this tool prints what it is given and
 * never talks to the API, so printing cards cannot silently rotate a table token.
 */

import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith('--')) continue;
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) {
      args[key.slice(2)] = 'true';
    } else {
      args[key.slice(2)] = value;
      index += 1;
    }
  }
  return args;
}

/** "1-24,30" → [1…24, 30] */
function parseTableRange(spec) {
  const tables = [];
  for (const part of spec.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [from, to] = trimmed.split('-').map((value) => Number.parseInt(value, 10));
    if (Number.isNaN(from)) continue;
    const end = Number.isNaN(to) ? from : to;
    for (let table = from; table <= end; table += 1) tables.push(table);
  }
  return tables;
}

async function qr(text, size) {
  return QRCode.toBuffer(text, {
    type: 'png',
    errorCorrectionLevel: 'M',
    margin: 1,
    width: size,
    color: { dark: '#111111', light: '#ffffff' },
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const restaurant = args.restaurant ?? 'BhojonDine';
  const baseUrl = (args['base-url'] ?? 'https://order.example.com').replace(/\/$/, '');
  const out = resolve(args.out ?? 'docs/table-cards/table-cards.pdf');
  const tables = parseTableRange(args.tables ?? '1-12');
  const ssid = args['wifi-ssid'] ?? '';
  const wifiPassword = args['wifi-password'] ?? '';
  const tokens = args.tokens ? JSON.parse(args.tokens) : null;

  mkdirSync(dirname(out), { recursive: true });

  const doc = new PDFDocument({ size: 'A5', margin: 28, autoFirstPage: false });
  const stream = createWriteStream(out);
  doc.pipe(stream);

  for (const table of tables) {
    // A card is printed per table; without a token map the URL is still useful for a
    // dry run, and the placeholder makes that obvious on paper.
    const token = tokens?.[table] ?? tokens?.[String(table)] ?? `table-${table}`;
    const url = `${baseUrl}/t/${token}`;
    const menuQr = await qr(url, 380);

    doc.addPage();

    doc
      .font('Helvetica-Bold')
      .fontSize(22)
      .fillColor('#111111')
      .text(restaurant, { align: 'center' });
    doc.moveDown(0.2);
    doc
      .font('Helvetica')
      .fontSize(11)
      .fillColor('#555555')
      .text('Scan to see the menu and order from your phone', { align: 'center' });
    doc.moveDown(0.6);

    doc.image(menuQr, (doc.page.width - 190) / 2, doc.y, { width: 190, height: 190 });
    doc.y += 200;

    doc
      .font('Helvetica-Bold')
      .fontSize(30)
      .fillColor('#111111')
      .text(`Table ${table}`, { align: 'center' });
    doc.moveDown(0.15);
    doc
      .font('Helvetica')
      .fontSize(10)
      .fillColor('#333333')
      .text(url.replace(/^https?:\/\//, ''), { align: 'center' });
    doc.moveDown(0.1);
    doc
      .fontSize(9)
      .fillColor('#777777')
      .text('No internet? Ask a member of staff for the paper menu.', { align: 'center' });

    if (ssid) {
      // Wi-Fi QR uses the standard `WIFI:` payload iOS and Android both understand.
      const wifiPayload = `WIFI:T:WPA;S:${ssid};P:${wifiPassword};;`;
      const wifiQr = await qr(wifiPayload, 120);
      doc.moveDown(0.8);
      const wifiY = doc.y;
      doc.image(wifiQr, doc.page.width / 2 - 60, wifiY, { width: 78, height: 78 });
      doc
        .font('Helvetica')
        .fontSize(9)
        .fillColor('#333333')
        .text('Guest Wi-Fi', doc.page.width / 2 + 24, wifiY + 18, { width: 120 });
      doc
        .fontSize(8)
        .fillColor('#777777')
        .text(ssid, doc.page.width / 2 + 24, wifiY + 32, { width: 120 });
      doc.y = wifiY + 88;
    }

    // Footer: the inspection line. Staff initial it daily (docs/table-cards.md).
    doc
      .font('Helvetica')
      .fontSize(7)
      .fillColor('#999999')
      .text(
        `Issued ${new Date().toISOString().slice(0, 10)} · sticker intact ☐ · inspected ☐   ` +
          `${restaurant} · table ${table}`,
        28,
        doc.page.height - 40,
        { align: 'center', width: doc.page.width - 56 },
      );
  }

  doc.end();
  await new Promise((resolvePromise, reject) => {
    stream.on('finish', resolvePromise);
    stream.on('error', reject);
  });
  console.log(`wrote ${out} (${tables.length} cards)`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
