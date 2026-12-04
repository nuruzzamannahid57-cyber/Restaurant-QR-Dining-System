import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import sharp from 'sharp';
import { createStaff, createTestApp, login, stepUp, TestContext } from './support/test-app';

/**
 * Uploads against a *real* clamd (docker-compose service, or the `clamav` CI job).
 *
 * The point of this test is the INSTREAM protocol: framing, the length prefix and
 * the terminating zero-length chunk. A mock scanner proves the wiring, not the
 * wire format, so this runs whenever `CLAMAV_HOST` is set and is skipped otherwise.
 */
const host = process.env.CLAMAV_HOST;
const describeIfScanner = host ? describe : describe.skip;

describeIfScanner('uploads: real ClamAV INSTREAM scan', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    // Real scanner: no UPLOAD_SCANNER override, so the ClamAvScanner is used.
    delete process.env.UPLOAD_SCANNER;
    process.env.UPLOAD_DIR = mkdtempSync(join(tmpdir(), 'qrdining-clamav-uploads-'));
    ctx = await createTestApp();
  }, 60_000);

  afterAll(async () => {
    await ctx?.close();
  });

  it('CLM-01 stores an accepted image after a real scan returns CLEAN', async () => {
    const adminUser = await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled' });
    const admin = await login(ctx, adminUser);
    const token = await stepUp(ctx, adminUser, admin, 'MENU_WRITE');

    const png = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 5, g: 90, b: 160 } },
    })
      .png()
      .toBuffer();

    const response = await request(ctx.server)
      .post('/admin/uploads?purpose=MENU_ITEM')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Step-Up-Token', token)
      .attach('file', png, { filename: 'dish.png', contentType: 'image/png' })
      .expect(201);

    const media = await request(ctx.server).get(response.body.url).expect(200);
    expect(media.headers['content-type']).toBe('image/webp');
  }, 120_000);
});
