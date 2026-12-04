import { Injectable } from '@nestjs/common';
import { TokenService } from '../auth/token.service';
import { constantTimeEquals } from '../auth/secret-box';

/**
 * Double-submit CSRF: a random value in a readable cookie that the client must
 * echo in `X-CSRF-Token`. A cross-site attacker can cause the cookie to be sent
 * but cannot read it, so it cannot produce the header.
 */
@Injectable()
export class CsrfService {
  constructor(private readonly tokens: TokenService) {}

  issue(): string {
    return this.tokens.generateCsrfToken();
  }

  isValid(cookieValue: string | undefined, headerValue: string | undefined | string[]): boolean {
    const header = Array.isArray(headerValue) ? headerValue[0] : headerValue;
    if (!cookieValue || !header) return false;
    if (cookieValue.length < 16 || header.length < 16) return false;
    return constantTimeEquals(cookieValue, header);
  }
}
