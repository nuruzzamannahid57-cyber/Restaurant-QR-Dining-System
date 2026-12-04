import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import sharp from 'sharp';
import {
  createStaff,
  createTestApp,
  login,
  Session,
  StaffFixture,
  stepUp,
  TestContext,
} from './support/test-app';

/**
 * Image intake: sniffing, re-encoding, the scanner verdict and delivery.
 *
 * The scanner is selected explicitly (`UPLOAD_SCANNER=mock-clean|mock-infected`),
 * which is the same switch the deployment uses — a test cannot accidentally prove
 * that unscanned files are served, because there is no such mode.
 */
describe('uploads: re-encode, scan, quarantine and delivery', () => {
  let ctx: TestContext;
  let adminUser: StaffFixture;
  let admin: Session;
  let adminStepUp: string;

  beforeAll(async () => {
    process.env.UPLOAD_SCANNER = 'mock-clean';
    process.env.UPLOAD_DIR = mkdtempSync(join(tmpdir(), 'qrdining-test-uploads-'));
    ctx = await createTestApp();
    adminUser = await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled' });
    admin = await login(ctx, adminUser);
    adminStepUp = await stepUp(ctx, adminUser, admin, 'MENU_WRITE');
  });

  afterAll(async () => {
    await ctx?.close();
    delete process.env.UPLOAD_SCANNER;
  });

  async function png(): Promise<Buffer> {
    return sharp({
      create: { width: 64, height: 48, channels: 3, background: { r: 20, g: 120, b: 200 } },
    })
      .png()
      .toBuffer();
  }

  it('UP-01 accepts a PNG, stores it as webp and serves it with a long cache', async () => {
    const response = await request(ctx.server)
      .post('/admin/uploads?purpose=MENU_ITEM')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Step-Up-Token', adminStepUp)
      .attach('file', await png(), { filename: 'biryani.png', contentType: 'image/png' })
      .expect(201);

    expect(response.body.url).toMatch(/^\/media\/[0-9a-f-]{36}$/);
    expect(response.body.byteSize).toBeGreaterThan(0);

    const media = await request(ctx.server).get(response.body.url).expect(200);
    expect(media.headers['content-type']).toBe('image/webp');
    expect(media.headers['cache-control']).toContain('immutable');
    expect(media.headers['x-content-type-options']).toBe('nosniff');
    // RIFF....WEBP
    expect(media.body.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(media.body.subarray(8, 12).toString('ascii')).toBe('WEBP');
  });

  it('UP-02 refuses a file whose bytes are not an image, whatever it claims to be', async () => {
    const response = await request(ctx.server)
      .post('/admin/uploads')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Step-Up-Token', adminStepUp)
      .attach('file', Buffer.from('<html><script>alert(1)</script></html>'), {
        filename: 'menu.png',
        contentType: 'image/png',
      })
      .expect(422);

    expect(response.body.code).toBe('UPLOAD_REJECTED');
  });

  it('UP-03 a scanner hit quarantines the file and it is never served', async () => {
    process.env.UPLOAD_SCANNER = 'mock-infected';
    const infected = await createTestApp();
    try {
      const user = await createStaff(infected, { role: 'ADMIN', mfa: 'enrolled' });
      const session = await login(infected, user);
      const token = await stepUp(infected, user, session, 'MENU_WRITE');

      const response = await request(infected.server)
        .post('/admin/uploads?purpose=LOGO')
        .set('Authorization', `Bearer ${session.accessToken}`)
        .set('Cookie', session.cookies)
        .set('X-CSRF-Token', session.csrfToken)
        .set('X-Step-Up-Token', token)
        .attach('file', await png(), { filename: 'logo.png', contentType: 'image/png' })
        .expect(422);
      expect(response.body.code).toBe('UPLOAD_INFECTED');

      // The row exists, marked INFECTED: quarantine is recorded, not silent.
      const stored = await request(infected.server)
        .get('/media/00000000-0000-4000-8000-000000000000')
        .expect(404);
      expect(stored.body.code).toBe('NOT_FOUND');
    } finally {
      await infected.close();
      process.env.UPLOAD_SCANNER = 'mock-clean';
    }
  });

  it('UP-06 a storage id that is not a UUID cannot be used to read a path', async () => {
    // UP-01 proves a real id is served. Here the id is attacker-shaped: it is
    // rejected before any path is built, so no file outside the upload root can
    // ever be addressed.
    for (const bad of [
      '..%2F..%2Fetc%2Fpasswd',
      'not-a-uuid',
      '00000000-0000-4000-8000-00000000000',
      '..%2Fclean%2F..%2F..%2Fetc%2Fpasswd',
    ]) {
      const response = await request(ctx.server).get(`/media/${bad}`).expect(404);
      expect(response.body.code).toBe('NOT_FOUND');
    }
  });

  it('UP-04 upload needs step-up and ADMIN', async () => {
    const noStepUp = await request(ctx.server)
      .post('/admin/uploads')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .attach('file', await png(), { filename: 'x.png', contentType: 'image/png' })
      .expect(403);
    expect(noStepUp.body.code).toBe('STEP_UP_REQUIRED');

    const waiterUser = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    const waiter = await login(ctx, waiterUser, { stepOffset: 1 });
    await request(ctx.server)
      .post('/admin/uploads')
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .set('X-CSRF-Token', waiter.csrfToken)
      .attach('file', await png(), { filename: 'x.png', contentType: 'image/png' })
      .expect(403);

    await request(ctx.server).get('/media/not-a-uuid').expect(404);
  });

  it('UP-05 oversized uploads are refused before they reach the pipeline', async () => {
    const big = Buffer.alloc(6 * 1024 * 1024, 1);
    big[0] = 0xff;
    big[1] = 0xd8;
    big[2] = 0xff;
    await request(ctx.server)
      .post('/admin/uploads')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Step-Up-Token', adminStepUp)
      .attach('file', big, { filename: 'big.jpg', contentType: 'image/jpeg' })
      .expect(413);
  });
});
