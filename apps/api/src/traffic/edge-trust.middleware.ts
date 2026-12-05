import { NextFunction, Request, Response } from 'express';
import { buildProblem } from '../common/problem';
import { EDGE_ASSERTION_HEADER, verifyEdgeAssertion } from './edge-assertion';

/**
 * Headers that a client may set and that must never influence identity here.
 *
 * `x-forwarded-for` is deliberately absent: on the compose/VPS path Caddy appends it and
 * `TrafficService` resolves the address from it under its own trusted-proxy rules (ADR
 * D-26), and that control must keep working. When an edge assertion is in play the header
 * is removed below instead, because then the only address that counts is the signed one.
 *
 * `x-vercel-forwarded-for` is stripped in every mode for the same reason as
 * `cf-connecting-ip`: the Vercel deployment signs the address in `apps/web` before the
 * request leaves that tier, so an unsigned copy arriving at the API is either a
 * misconfiguration or a client trying to pick its own identity. Neither should survive.
 */
const ALWAYS_UNTRUSTED = ['cf-connecting-ip', 'x-vercel-forwarded-for', 'x-real-ip', 'forwarded'];

export interface EdgeTrustOptions {
  readonly mode: 'off' | 'optional' | 'required';
  readonly secret: string | null;
  readonly maxSkewSeconds: number;
}

/**
 * Establishes who the client is, or refuses to guess.
 *
 * Three modes, because two deployments exist:
 *
 *  - `off` — the compose/VPS path. Caddy is the trusted proxy and `TrafficService`
 *    resolves the address from `X-Forwarded-For` under its own rules (ADR D-26). The
 *    middleware still strips client-supplied `CF-Connecting-IP`, which nothing on that
 *    path should ever send.
 *  - `optional` — Cloudflare during migration: a valid assertion is believed, an
 *    absent one falls back to the socket address.
 *  - `required` — Cloudflare production. No valid assertion means no service: the
 *    request is refused with `UNTRUSTED_EDGE` before any handler, limiter or session
 *    check sees it. The container has no public port, so every legitimate caller
 *    arrives through the Worker and carries one.
 */
export function edgeTrust(options: EdgeTrustOptions) {
  return function edgeTrustMiddleware(
    request: Request,
    response: Response,
    next: NextFunction,
  ): void {
    const presented = request.headers[EDGE_ASSERTION_HEADER];
    const value = Array.isArray(presented) ? presented[0] : presented;
    const verification = verifyEdgeAssertion(value, {
      secret: options.secret,
      maxSkewSeconds: options.maxSkewSeconds,
    });

    // Whatever the outcome, attacker-controlled forwarding headers do not survive this
    // line. When the signature is good the only forwarding header downstream is the one
    // we wrote ourselves.
    for (const header of ALWAYS_UNTRUSTED) delete request.headers[header];
    if (options.mode !== 'off') delete request.headers['x-forwarded-for'];
    delete request.headers[EDGE_ASSERTION_HEADER];

    if (verification.ok) {
      request.headers['x-forwarded-for'] = verification.assertion.ip;
      (request as Request & { edgeClientIp?: string }).edgeClientIp = verification.assertion.ip;
      next();
      return;
    }

    if (options.mode === 'required') {
      const requestId = String(response.getHeader('X-Request-Id') ?? '') || null;
      response
        .status(403)
        .contentType('application/problem+json')
        .json(
          buildProblem('UNTRUSTED_EDGE', 'This request did not come from the edge proxy.', {
            requestId,
            instance: request.originalUrl ?? null,
          }),
        );
      return;
    }

    next();
  };
}
