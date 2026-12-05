import { getContainer } from '@cloudflare/containers';
import type { WorkerEnv } from './container';

// The Durable Object class must be exported from the Worker's entry module; wrangler
// resolves `class_name: "ApiContainer"` in wrangler.jsonc against this export.
export { ApiContainer } from './container';

/**
 * The Durable Object name. A named instance is one container, everywhere in the world,
 * and that is the property two controls depend on:
 *
 *  * Socket.IO holds its rooms in process memory (ADR CF-8). Two instances would mean
 *    two Socket.IO servers with no adapter between them, and a waiter's device would
 *    miss events from the other half of the room.
 *  * The in-memory rate-limit and MFA-challenge stores are per process (docs/decisions.md
 *    D-38); one instance keeps them meaning what they were designed to mean.
 */
export const API_INSTANCE = 'primary';

export default {
  /**
   * Every request that reaches this Worker is forwarded to the container, unchanged.
   *
   * The Worker is not publicly routed (`workers_dev` and `preview_urls` are off, no
   * route is declared), so the only caller is the web Worker's `API` service binding.
   * The client address arrives as a signed header, which the API verifies itself —
   * this layer deliberately does not rewrite it (ADR CF-1).
   */
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return getContainer(env.API_CONTAINER, API_INSTANCE).fetch(request);
  },

  /**
   * Keep-alive. A cron trigger wakes the Worker whether or not anyone is ordering, and
   * this call renews the container's activity timeout — the documented pattern for a
   * container that must not sleep mid-service.
   *
   * It is also the cheapest health signal available: if the container cannot answer its
   * own liveness probe, the cron fails and Cloudflare's own metrics show it.
   */
  async scheduled(_event: ScheduledController, env: WorkerEnv): Promise<void> {
    try {
      const response = await getContainer(env.API_CONTAINER, API_INSTANCE).fetch(
        new Request('http://container/health/live', { method: 'GET' }),
      );
      // Drain the body so the subrequest completes rather than being cancelled.
      await response.body?.cancel();
      if (!response.ok) {
        console.error(`keep-alive: /health/live answered ${response.status}`);
      }
    } catch (error) {
      console.error(`keep-alive failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};
