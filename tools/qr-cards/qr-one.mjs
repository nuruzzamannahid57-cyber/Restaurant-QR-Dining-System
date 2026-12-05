#!/usr/bin/env node
/**
 * One QR code, for testing a table link before anyone prints anything.
 *
 *   node tools/qr-cards/qr-one.mjs \
 *     --base-url https://order.example.com \
 *     --token 3f2a…22c1 \
 *     --out /tmp/table-7.png
 *
 *   node tools/qr-cards/qr-one.mjs --url https://order.example.com/t/3f2a… --out qr.png
 *
 * The printable-card tool next door (`generate.mjs`) is for the print run: A5 pages,
 * Wi-Fi codes, serials. This one answers the smaller, more frequent question — "does
 * the link on this card actually open the right table?" — with a single image you can
 * scan from a phone in the time it takes to walk to the table.
 *
 * A token is not a secret from the people at that table (it is printed on the card),
 * but it is the *only* thing that decides which bill an order lands on, so this tool
 * never invents one: pass the token the API gave you, or pass a deliberately fake one
 * to check what the app does when a table does not exist. It writes the URL it encoded
 * to stdout so the QR can be checked against it without a phone.
 *
 * No dependency is added for this: `qrcode` is already pinned in this package for
 * `generate.mjs`.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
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

/** The URL a guest's camera will open. One function, so the log line and the code agree. */
function tableUrl({ url, baseUrl, token }) {
  if (url) return url;
  if (!baseUrl || !token) {
    throw new Error('give --url, or both --base-url and --token');
  }
  return `${baseUrl.replace(/\/$/, '')}/t/${encodeURIComponent(token)}`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const target = tableUrl({ url: args.url, baseUrl: args['base-url'], token: args.token });
  const out = resolve(args.out ?? 'table-qr.png');
  const width = Number.parseInt(args.width ?? '1024', 10);

  mkdirSync(dirname(out), { recursive: true });
  const png = await QRCode.toBuffer(target, {
    type: 'png',
    // H rather than M: a test QR gets photographed off a screen, and the extra
    // redundancy is what survives a bad angle or a fingerprint on the lens.
    errorCorrectionLevel: 'H',
    margin: 4,
    width: Number.isNaN(width) ? 1024 : width,
    color: { dark: '#111111', light: '#ffffff' },
  });

  writeFileSync(out, png);
  process.stdout.write(`encoded: ${target}\nwritten: ${out} (${png.length} bytes)\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
