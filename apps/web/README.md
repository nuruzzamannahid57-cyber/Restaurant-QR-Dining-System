# apps/web — placeholder

The Next.js PWA (guest menu, kitchen display, waiter, cashier, admin) lands in **step 5**
of the build order (`docs/architecture.md` §13). This directory is intentionally a
placeholder so that the workspace layout, CI pipeline and Docker build already know
where it will go.

Nothing here is imported by the API. The placeholder keeps `npm install` fast and keeps
the monorepo shape honest rather than adding a half-configured Next.js app that nobody
runs yet.

When step 5 starts, this package gains `next`, `react`, `tailwindcss` and the app router
tree, and the root `build` script composes it after `packages/shared` and `apps/api`.
