import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AppConfigService } from '../config/config.module';
import { AppLogger } from '../logging/logger.module';

export interface BreachResult {
  readonly breached: boolean;
  /** False when the check could not run (network, disabled) — never blocks a login. */
  readonly checked: boolean;
}

export type BreachFetcher = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<{
  ok: boolean;
  text(): Promise<string>;
}>;

/**
 * Breached-password check using the Have I Been Pwned k-anonymity range API
 * (D-10): only the first five hex characters of the SHA-1 leave the server, the
 * password never does, and the response is matched locally.
 *
 * Fail-open by design and by documentation: if the API is unreachable, the
 * password policy still applies (length, denylist) and the user is not blocked by
 * an outage of a third party. The failure is logged at warn level so it shows up
 * in alerting rather than going unnoticed.
 */
@Injectable()
export class BreachCheckService {
  private static readonly ENDPOINT = 'https://api.pwnedpasswords.com/range/';
  private static readonly TIMEOUT_MS = 2_000;

  private fetcher: BreachFetcher = (url, init) => fetch(url, init);

  constructor(
    private readonly config: AppConfigService,
    private readonly logger: AppLogger,
  ) {}

  /** Test seam: replace the HTTP client without touching global fetch. */
  setFetcher(fetcher: BreachFetcher): void {
    this.fetcher = fetcher;
  }

  async isBreached(password: string): Promise<BreachResult> {
    if (!this.config.all.breachCheckEnabled) return { breached: false, checked: false };
    const digest = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
    const prefix = digest.slice(0, 5);
    const suffix = digest.slice(5);

    try {
      const response = await this.fetcher(`${BreachCheckService.ENDPOINT}${prefix}`, {
        signal: AbortSignal.timeout(BreachCheckService.TIMEOUT_MS),
      });
      if (!response.ok) {
        this.logger.warn('breach check returned a non-2xx response', { status: 'non-2xx' });
        return { breached: false, checked: false };
      }
      const body = await response.text();
      const breached = body
        .split('\n')
        .map((line) => line.trim())
        .some((line) => {
          const [candidate] = line.split(':');
          return candidate?.toUpperCase() === suffix;
        });
      return { breached, checked: true };
    } catch (error) {
      this.logger.warn('breach check unavailable; continuing without it', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
      return { breached: false, checked: false };
    }
  }
}
