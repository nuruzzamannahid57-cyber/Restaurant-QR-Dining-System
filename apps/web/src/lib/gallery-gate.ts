/**
 * The gallery is a development tool, not a page. In a production build it must be
 * indistinguishable from a route that does not exist — a 404, not a "you are not
 * allowed" page, because the latter confirms the route is there.
 *
 * It is a function rather than an inline check so it can be tested: the page itself is
 * a server component and hard to render in a unit test, and "it is gated" is exactly the
 * kind of claim that should be backed by an assertion (see gallery-gate.test.ts).
 */
export function galleryEnabled(
  nodeEnv: string | undefined = process.env.NODE_ENV,
  flag: string | undefined = process.env.ENABLE_GALLERY,
): boolean {
  return nodeEnv !== 'production' || flag === '1';
}
