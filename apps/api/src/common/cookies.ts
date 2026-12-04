import { Response } from 'express';

export interface CookieOptions {
  readonly maxAgeSeconds?: number;
  readonly httpOnly?: boolean;
  readonly secure?: boolean;
  readonly sameSite?: 'Strict' | 'Lax';
  readonly path?: string;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  // Prototype-less: these names come from a request header and are looked up by
  // name later, so `__proto__` must not resolve to anything.
  const cookies = Object.create(null) as Record<string, string>;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    const name = part.slice(0, separator).trim();
    const rawValue = part.slice(separator + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
  }
  return cookies;
}

export function serialiseCookie(name: string, value: string, options: CookieOptions = {}): string {
  const segments = [`${name}=${encodeURIComponent(value)}`];
  segments.push(`Path=${options.path ?? '/'}`);
  if (options.maxAgeSeconds !== undefined)
    segments.push(`Max-Age=${Math.trunc(options.maxAgeSeconds)}`);
  if (options.httpOnly) segments.push('HttpOnly');
  if (options.secure) segments.push('Secure');
  if (options.sameSite) segments.push(`SameSite=${options.sameSite}`);
  return segments.join('; ');
}

export function setCookie(
  res: Response,
  name: string,
  value: string,
  options: CookieOptions = {},
): void {
  const existing = res.getHeader('Set-Cookie');
  const cookie = serialiseCookie(name, value, options);
  if (!existing) {
    res.setHeader('Set-Cookie', [cookie]);
    return;
  }
  const list = Array.isArray(existing) ? existing : [String(existing)];
  res.setHeader('Set-Cookie', [...list, cookie]);
}

export function clearCookie(res: Response, name: string, options: CookieOptions = {}): void {
  setCookie(res, name, '', { ...options, maxAgeSeconds: 0 });
}
