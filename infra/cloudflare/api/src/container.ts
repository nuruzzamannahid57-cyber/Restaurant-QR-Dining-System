import { Container } from '@cloudflare/containers';

/** The port the API image listens on (`Dockerfile` → `PORT=3000`). */
export const API_PORT = 3000;

export interface WorkerEnv {
  readonly API_CONTAINER: DurableObjectNamespace;
  /**
   * Every secret the API needs is set on *this* Worker with `wrangler secret put`; the
   * container receives them as environment variables (ADR CF-5). Nothing here is read
   * by the Worker itself except to forward it.
   */
  readonly [name: string]: unknown;
}

/**
 * The variables handed to the API process.
 *
 * Everything string-valued in the Worker's environment is forwarded — vars and secrets
 * alike — and every binding (Durable Object namespaces, service bindings) is skipped,
 * because a binding is an object and has no business in a container's environment.
 * The filter is by type rather than by name so a new secret needs no change here.
 */
export function containerEnvironment(env: WorkerEnv): Record<string, string> {
  const forwarded: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (typeof value === 'string') forwarded[name] = value;
  }
  return forwarded;
}

/**
 * One long-lived instance running the API image.
 *
 * `sleepAfter` is deliberately long: this process holds Socket.IO connections for every
 * open table, and a sleeping instance drops them. The cron trigger in
 * `wrangler.jsonc` touches `/health/live` every five minutes, which renews the activity
 * timeout, so in practice the instance stays up all day and a cold start (1–3 s, plus
 * the clamd signature check) is only paid after a deploy, an OOM restart or a quiet
 * night. Cost and the alternative are in docs/cloudflare-architecture.md, ADR CF-7.
 */
export class ApiContainer extends Container<WorkerEnv> {
  defaultPort = API_PORT;
  requiredPorts = [API_PORT];
  sleepAfter = '2h';
  enableInternet = true;
  envVars: Record<string, string>;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    this.envVars = containerEnvironment(env);
  }
}
