import type { NextFunction, Request, Response } from 'express';
import { edgeTrust } from './edge-trust.middleware';
import { signEdgeAssertion } from './edge-assertion';
import { TrafficService } from './traffic.service';

const SECRET = 'edge-secret-edge-secret-edge-secret-32';

function fakeRequest(headers: Record<string, string>, overrides: Record<string, unknown> = {}) {
  return {
    headers: { ...headers },
    originalUrl: '/orders/current',
    ...overrides,
  } as unknown as Request;
}

function fakeResponse() {
  const response = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    contentType() {
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
    getHeader() {
      return undefined;
    },
  };
  return response as unknown as Response & { statusCode: number; body: unknown };
}

const next = () => jest.fn() as unknown as NextFunction & { mock: { calls: unknown[][] } };

describe('edge trust middleware', () => {
  it('believes a signed address and drops the headers a client supplied', () => {
    const request = fakeRequest({
      'x-qrdining-edge': signEdgeAssertion({ clientIp: '203.0.113.9', secret: SECRET }),
      'x-forwarded-for': '1.2.3.4',
      'cf-connecting-ip': '1.2.3.4',
      'x-vercel-forwarded-for': '1.2.3.4',
      forwarded: 'for=1.2.3.4',
    });
    const proceed = next();
    edgeTrust({ mode: 'required', secret: SECRET, maxSkewSeconds: 90 })(
      request,
      fakeResponse(),
      proceed as unknown as NextFunction,
    );
    expect(proceed).toHaveBeenCalled();
    expect(request.headers['x-forwarded-for']).toBe('203.0.113.9');
    expect(request.headers['cf-connecting-ip']).toBeUndefined();
    expect(request.headers['x-vercel-forwarded-for']).toBeUndefined();
    expect(request.headers['forwarded']).toBeUndefined();
    expect(request.headers['x-qrdining-edge']).toBeUndefined();
    expect((request as Request & { edgeClientIp?: string }).edgeClientIp).toBe('203.0.113.9');
  });

  it('refuses an unsigned request outright in required mode', () => {
    const request = fakeRequest({ 'x-forwarded-for': '203.0.113.9' });
    const response = fakeResponse();
    const proceed = next();
    edgeTrust({ mode: 'required', secret: SECRET, maxSkewSeconds: 90 })(
      request,
      response,
      proceed as unknown as NextFunction,
    );
    expect(proceed).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(403);
    expect((response.body as { code?: string }).code).toBe('UNTRUSTED_EDGE');
  });

  it('ignores spoofed forwarding headers instead of failing open', () => {
    const request = fakeRequest({
      'x-forwarded-for': '10.0.0.5',
      'cf-connecting-ip': '10.0.0.5',
      'x-qrdining-edge': 'v1.1800000000.10.0.0.5.deadbeef',
    });
    const proceed = next();
    edgeTrust({ mode: 'optional', secret: SECRET, maxSkewSeconds: 90 })(
      request,
      fakeResponse(),
      proceed as unknown as NextFunction,
    );
    expect(proceed).toHaveBeenCalled();
    expect(request.headers['x-forwarded-for']).toBeUndefined();
    expect((request as Request & { edgeClientIp?: string }).edgeClientIp).toBeUndefined();
  });

  it('still strips Cloudflare headers when the edge layer is off (compose path)', () => {
    const request = fakeRequest({ 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '5.6.7.8' });
    const proceed = next();
    edgeTrust({ mode: 'off', secret: null, maxSkewSeconds: 90 })(
      request,
      fakeResponse(),
      proceed as unknown as NextFunction,
    );
    expect(proceed).toHaveBeenCalled();
    expect(request.headers['cf-connecting-ip']).toBeUndefined();
    // XFF survives on the VPS path: Caddy appends it and TrafficService owns that rule.
    expect(request.headers['x-forwarded-for']).toBe('5.6.7.8');
  });
});

describe('the verified address reaches traffic classification', () => {
  it('classifies a venue guest behind a Cloudflare Worker as VENUE', () => {
    // The whole point of the assertion: without it the peer is the Worker and every
    // guest would be OFF_SITE, losing the venue velocity rules and the audit trail.
    const traffic = new TrafficService({
      all: { trustedProxyCidrs: [], trustedProxyHops: 1 },
    } as never);
    traffic.updateVenueRanges(['10.20.0.0/16']);

    const request = fakeRequest({
      'x-qrdining-edge': signEdgeAssertion({ clientIp: '10.20.7.42', secret: SECRET }),
      'cf-connecting-ip': '203.0.113.200',
      'x-forwarded-for': '203.0.113.200',
    });
    const proceed = jest.fn();
    edgeTrust({ mode: 'required', secret: SECRET, maxSkewSeconds: 90 })(
      request,
      fakeResponse(),
      proceed as unknown as NextFunction,
    );

    expect(proceed).toHaveBeenCalled();
    const resolved = traffic.resolve(request);
    expect(resolved).toMatchObject({ ip: '10.20.7.42', source: 'edge' });
    expect(traffic.classify(resolved.ip)).toBe('VENUE');
  });
});
