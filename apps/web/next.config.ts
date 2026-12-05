import type { NextConfig } from 'next';

/**
 * The web app never talks to the API's host directly. Every browser request goes
 * to `/api/*` on this origin and Next proxies it to the API server, which means:
 *
 *  * the API origin is a server-side secret, not something a megaphone in a lobby
 *    can point at another host;
 *  * the staff refresh cookie and the CSRF cookie are first-party, so `SameSite`
 *    and `__Host-` prefixes work without a CORS exemption;
 *  * a browser on the guest Wi-Fi needs one host to reach, not two.
 */
const apiOrigin = process.env.API_ORIGIN ?? 'http://127.0.0.1:3001';

const config: NextConfig = {
  reactStrictMode: true,
  /*
   * Dish photography is served by our own API (`/media/:id`, already re-encoded and
   * scanned) and optimised by Next's own image pipeline — same origin, same process,
   * no third-party image host. AVIF first with WebP behind it: both are produced from
   * the uploaded WebP, cached for a year, and served with an immutable hash in the URL.
   */
  images: {
    formats: ['image/avif', 'image/webp'],
    deviceSizes: [360, 390, 412, 640, 768, 1024, 1280],
    imageSizes: [64, 96, 128, 256, 384],
    minimumCacheTTL: 31_536_000,
    dangerouslyAllowSVG: false,
  },
  poweredByHeader: false,
  output: 'standalone',
  // Dev-server asset checks: the sandbox preview is served from a generated host,
  // and CI runs on localhost. Nothing else is allowed in by default.
  allowedDevOrigins: [
    'localhost:3000',
    '127.0.0.1:3000',
    ...(process.env.ALLOWED_DEV_ORIGINS?.split(',').map((value) => value.trim()) ?? []),
    '*.e2b.app',
  ],
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiOrigin}/:path*` }];
  },
  async headers() {
    return [
      {
        // Belt and braces with `middleware.ts`: a CDN or a misconfigured proxy
        // must not be able to strip the framing and sniffing protections.
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default config;
