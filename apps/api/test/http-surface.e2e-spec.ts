import request from 'supertest';
import { createTestApp, TestContext } from './support/test-app';

/** Security headers, health probes and problem-document behaviour. */
describe('HTTP surface', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it('HTTP-01 reports liveness and readiness', async () => {
    const live = await request(ctx.server).get('/health/live').expect(200);
    expect(live.body.status).toBe('ok');
    expect(typeof live.body.uptimeSeconds).toBe('number');

    const ready = await request(ctx.server).get('/health/ready').expect(200);
    expect(ready.body).toMatchObject({
      status: 'ok',
      checks: { database: true },
      driver: 'memory',
    });
  });

  it('HTTP-02 sends the API hardening headers', async () => {
    const response = await request(ctx.server).get('/health/live').expect(200);

    expect(response.headers['content-security-policy']).toContain("default-src 'none'");
    expect(response.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['permissions-policy']).toContain('camera=()');
    expect(response.headers['x-powered-by']).toBeUndefined();
    // HSTS is off for plain-HTTP development; the production config turns it on.
    expect(response.headers['strict-transport-security']).toBeUndefined();
  });

  it('HTTP-03 marks auth responses as uncacheable', async () => {
    const response = await request(ctx.server)
      .post('/auth/login')
      .send({ email: 'nobody@test.local', password: 'whatever-123456' });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('HTTP-04 echoes a valid request id and generates one otherwise', async () => {
    const echoed = await request(ctx.server)
      .get('/health/live')
      .set('X-Request-Id', 'client-supplied-123456');
    expect(echoed.headers['x-request-id']).toBe('client-supplied-123456');

    const generated = await request(ctx.server).get('/health/live').set('X-Request-Id', 'bad id!');
    expect(generated.headers['x-request-id']).not.toBe('bad id!');
    expect(String(generated.headers['x-request-id'])).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('HTTP-05 answers unknown routes with a problem document', async () => {
    const response = await request(ctx.server).get('/does/not/exist');
    expect(response.status).toBe(404);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.body).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(response.body.requestId).toBeTruthy();
  });

  it('HTTP-06 rejects an oversized body with 413 rather than crashing', async () => {
    const payload = { email: 'a@b.test', password: 'x'.repeat(2_000_000) };
    const response = await request(ctx.server).post('/auth/login').send(payload);
    expect([413, 400]).toContain(response.status);
  });

  it('HTTP-07 does not leak CORS to an unlisted origin', async () => {
    const response = await request(ctx.server)
      .get('/health/live')
      .set('Origin', 'https://evil.example');
    expect(response.headers['access-control-allow-origin']).toBeUndefined();

    const allowed = await request(ctx.server)
      .get('/health/live')
      .set('Origin', 'https://console.test');
    expect(allowed.headers['access-control-allow-origin']).toBe('https://console.test');
  });

  it('HTTP-08 answers a preflight for an allowed origin', async () => {
    const response = await request(ctx.server)
      .options('/auth/login')
      .set('Origin', 'https://console.test')
      .set('Access-Control-Request-Method', 'POST');
    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-methods']).toContain('POST');
  });
});
