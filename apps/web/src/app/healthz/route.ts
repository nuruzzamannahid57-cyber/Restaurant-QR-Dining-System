/**
 * Container health probe for the web tier.
 *
 * Deliberately dependency-free: it answers "is this process serving requests",
 * which is what a restart should be based on. Readiness of the *product* is the
 * API's `/health/ready` — the edge checks that separately, so a database outage
 * never restarts a healthy web process (and never hides one behind it).
 */
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return Response.json(
    { status: 'ok', uptimeSeconds: Math.floor(process.uptime()) },
    { headers: { 'cache-control': 'no-store' } },
  );
}
