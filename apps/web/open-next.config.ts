import { defineCloudflareConfig } from '@opennextjs/cloudflare';

/**
 * Cloudflare deployment build settings for the guest/staff web tier.
 *
 * Deliberately empty: this app has no ISR revalidation and no `unstable_cache`, so it
 * needs no incremental cache, tag cache or queue. Everything that is cacheable is
 * either an immutable build asset (served by the Assets binding) or an API response
 * with its own `Cache-Control` — see docs/cloudflare-architecture.md, ADR CF-3.
 *
 * If a page ever needs revalidation, add the R2 incremental cache here rather than a
 * module-level cache: a Worker is not a stable place for process state.
 */
export default defineCloudflareConfig({});
