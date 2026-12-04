# Dependencies — every pin, and why

Policy: **exact versions only** (no `^`, no `~`), committed `package-lock.json`,
`npm ci --ignore-scripts` in CI and in the image, Dependabot for updates, SBOM
published per build. A dependency is added only when it removes more risk than it
adds; anything that could be written in 100 lines is written in 100 lines.

Verified against the registry on 2026-12-03 (`npm view <pkg> version`), pinned to
the current stable release in the 11.x / 6.x lines the project targets.

## Runtime — `apps/api`

| Package                    | Pin     | Why this package                                                                                                           | Why this version                                                                                                                                                   | Alternatives rejected                                                                                                                   |
| -------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `@nestjs/common`           | 11.2.12 | Framework chosen by the user. Gives DI, guards, pipes, interceptors — the structure the RBAC/CSRF/step-up chain depends on | Latest 11.x patch; 12.x is the current `latest` tag but its ecosystem (testing, platform-express) is not yet aligned, and the config/guard APIs we rely on changed | Express "by hand": the authorization-matrix test needs a declarative guard chain                                                        |
| `@nestjs/core`             | 11.2.12 | Must match `@nestjs/common` exactly                                                                                        | Same as above — mismatched Nest packages fail at runtime in ways tsc cannot see                                                                                    | —                                                                                                                                       |
| `@nestjs/platform-express` | 11.2.12 | Express adapter: cookie parsing, `trust proxy` handling and raw-body capture all matter for the auth/webhook design        | Tracks the framework pin                                                                                                                                           | Fastify adapter: raw-body capture for webhook signatures is more awkward; Express middleware ecosystem is what the security docs assume |
| `@node-rs/argon2`          | 2.2.2   | argon2id with no postinstall compilation, prebuilt for linux-x64/arm64 (B4)                                                | 2.2.2 is the current stable; the Rust binding exposes the parameters (`memoryCost`, `timeCost`, `parallelism`) we pin in `password.service.ts`                     | `argon2` (node-gyp, `--ignore-scripts` would break it), `bcrypt` (no argon2id)                                                          |
| `@prisma/client`           | 6.19.3  | Prisma is the required ORM; the client is what the `Db` adapter drives                                                     | Must equal the `prisma` CLI pin. 7.x is a release-candidate line; 8.x crashes our install path                                                                     | Drizzle/knex: rejected — the schema-first workflow is part of the deliverable                                                           |
| `dotenv`                   | 18.0.10 | `main.ts` and the seed load `.env` before configuration is validated                                                       | Current stable                                                                                                                                                     | `dotenv-flow`: extra layering we do not need                                                                                            |
| `helmet`                   | 8.3.0   | One audited place for CSP, HSTS, `nosniff`, referrer and permissions policies (B2, B6)                                     | 8.x is the current major; 7.x lacks the `Permissions-Policy` defaults we configure                                                                                 | Hand-rolled `res.setHeader` calls: easy to forget one, impossible to review                                                             |
| `pino`                     | 9.14.0  | Structured JSON logging with redaction and a request-scoped child logger (B13)                                             | 9.x current; pino 10 is not yet released                                                                                                                           | `winston` (slower, weaker redaction), Nest's default logger (unstructured text)                                                         |
| `reflect-metadata`         | 0.2.2   | Required by Nest's decorators                                                                                              | Required peer of Nest 11                                                                                                                                           | —                                                                                                                                       |
| `rxjs`                     | 7.8.2   | Required peer of Nest 11                                                                                                   | 8.x is pre-release                                                                                                                                                 | —                                                                                                                                       |
| `zod`                      | 4.6.7   | Runtime validation with **unknown-key rejection** (`.strict()`) for env and every request body (B1)                        | 4.x is the current major; the v4 API (`.strict()`, `z.infer`) is what the DTOs use                                                                                 | `class-validator`: decorator metadata + `emitDecoratorMetadata` makes "unknown key" rejection a global-pipe configuration hazard        |

Deliberately **not** installed: `otplib` (removed — TOTP lives in
`src/auth/totp.ts` in ~80 lines, pinned to SHA-1/6-digit/30-second, with an
explicit replay guard; a dependency here would only hide the algorithm), a JWT
library (`jsonwebtoken` is a _dev_ dependency used only by tests to decode our
tokens — the API signs and verifies HS256 itself in `src/auth/jwt.ts` with a
pinned algorithm and explicit `alg` check, which is exactly the check
`jsonwebtoken@9` would make), a rate-limiter package (`src/rate-limit` is 200
lines and must implement the venue/account keying rules in D-11/D-25, which no
generic limiter expresses), `bcrypt`, and any SMTP/gateway SDK (later steps).

## Development — `apps/api`

| Package            | Pin     | Why                                                                                                                                                                                                        |
| ------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@nestjs/testing`  | 11.2.12 | `Test.createTestingModule` for the e2e suites; must match the framework pin                                                                                                                                |
| `@qrdining/shared` | 0.1.0   | The workspace package (roles, error codes, money, pagination types) — pinned to the local version                                                                                                          |
| `@types/express`   | 5.0.6   | Express 5 typings, matching `platform-express` 11                                                                                                                                                          |
| `@types/jest`      | 29.5.14 | Matches jest 29.7                                                                                                                                                                                          |
| `@types/node`      | 22.20.7 | Matches the Node 22.11 runtime (`.nvmrc`, `engines`)                                                                                                                                                       |
| `@types/supertest` | 7.2.1   | Matches supertest 7.3                                                                                                                                                                                      |
| `jest`             | 29.7.0  | Test runner; 30 changes the config surface ts-jest 29 depends on                                                                                                                                           |
| `jsonwebtoken`     | 9.0.3   | **Tests only**: independent verification of the tokens we mint, so `jwt.spec.ts` is not a tautology                                                                                                        |
| `prisma`           | 6.19.3  | CLI: `migrate deploy`, `generate`, `studio`. Must equal the client pin                                                                                                                                     |
| `supertest`        | 7.3.2   | In-process HTTP assertions against the real Nest app (no port, no network)                                                                                                                                 |
| `ts-jest`          | 29.4.15 | TypeScript transform for jest (keeps `emitDecoratorMetadata`, which the app's DI needs)                                                                                                                    |
| `ts-node`          | 10.9.2  | Runs `prisma/seed.ts`. **Chosen over tsx/esbuild deliberately**: esbuild does not emit decorator metadata, so `tsx` boots Nest with `UndefinedDependencyException`. `--transpile-only` keeps the seed fast |
| `typescript`       | 5.9.3   | TS 7.0.2 is the current `latest` tag and is not compatible with the Nest 11 / ts-jest 29 toolchain                                                                                                         |

## Root tooling

| Package                  | Pin    | Why                                                                                                |
| ------------------------ | ------ | -------------------------------------------------------------------------------------------------- |
| `eslint`                 | 9.39.5 | Flat config; the rules that ban raw SQL, `eval`, `child_process` and inline HTML live here (B1/B2) |
| `@eslint/js`             | 9.39.5 | Core recommended set, matched to the ESLint major                                                  |
| `typescript-eslint`      | 8.74.0 | `no-explicit-any`, unused vars, and the parser for the flat config                                 |
| `eslint-config-prettier` | 10.1.9 | Disables formatting rules so ESLint and Prettier never disagree                                    |
| `globals`                | 16.5.0 | Node/jest globals for the config                                                                   |
| `prettier`               | 3.10.2 | Formatting only, no semantic opinion                                                               |
| `typescript`             | 5.9.3  | Root copy for the shared package build                                                             |

## Transitive overrides

Two overrides exist because the Prisma 6.19 CLI drags in tooling with known
advisories. Both are patch/minor-level inside `@prisma/config` (the CLI's config
loader), none of them is on the request path, and the overrides keep
`npm audit --omit=dev --audit-level=high` at **zero** findings.

| Override              | Why                                                                                                            | Risk                                                                                                                                                             |
| --------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `effect: 3.22.6`      | `@prisma/config` pins `effect@3.21.0`, which has a ReDoS in its schema-template compiler (GHSA-7589-6fvf-x4pw) | Patch-level; the API never imports `effect`                                                                                                                      |
| `deepmerge-ts: 8.0.2` | `@prisma/config` pins `7.1.5`; the advisory (GHSA-ggr8-5vv4-36mx) is only patched from 8.0.0                   | Used only when a `prisma.config.ts` exists, which this repo does not have; if the Prisma CLI ever misbehaves, drop this override and record the advisory instead |

They are removed the moment Prisma ships a release that resolves them properly —
the Dependabot Prisma PR is the trigger to re-check.

## Version pins that are load-bearing

| Pin                                 | Reason it cannot float                                                             |
| ----------------------------------- | ---------------------------------------------------------------------------------- |
| Nest 11.2.12 (all three packages)   | Mixed Nest majors resolve differently at runtime than at compile time              |
| Prisma client = Prisma CLI (6.19.3) | The generated client refuses to load against a different CLI version               |
| `@node-rs/argon2` 2.2.2             | Hash parameters are stored inside the hash string; a major bump changes defaults   |
| `@types/express` 5.0.6              | Express 5 removed APIs; 4.x typings compile but lie (`req.query` is now read-only) |
| TypeScript 5.9.3                    | TS 7 is a different compiler (Go port) with no decorator-metadata support          |
| `ts-node` 10.9.2                    | The only seed runner that emits decorator metadata in this toolchain               |

## Update policy

- Dependabot opens grouped PRs weekly (`.github/dependabot.yml`); Nest, Prisma and
  tooling are grouped so a bump lands with a coherent set.
- `npm audit --omit=dev --audit-level=high` is **blocking** in CI. The full audit
  (including dev-only tooling) is advisory and tracked by Dependabot, because a
  ReDoS in a schema-compiler dependency that never runs in production is not a
  reason to block a release while a fix is unavailable.
- Every upgrade PR must keep `npm run verify` green and must not relax a pin to a
  range. Ranges are the reason the "works on my machine" class of supply-chain
  incident exists.
- `npm ci --ignore-scripts` everywhere means no install hook runs — not in CI, not
  in the image. Packages that need a postinstall step (Prisma's engine download)
  get it explicitly, as a visible build step.

## GitHub Actions pins

Every action is pinned to a **full commit SHA**, with the human-readable version in a
trailing comment. A tag (`@v4`) is a movable pointer: whoever can retag or compromise the
action's repository can change what runs in our pipeline without touching our code. A SHA
cannot be moved.

| Action                                  | Pinned SHA                                 | Version                 | Re-verify with                                                               |
| --------------------------------------- | ------------------------------------------ | ----------------------- | ---------------------------------------------------------------------------- |
| `actions/checkout`                      | `11d5960a326750d5838078e36cf38b85af677262` | v4.4.0                  | `git ls-remote https://github.com/actions/checkout refs/tags/v4.4.0`         |
| `actions/setup-node`                    | `49933ea5288caeca8642d1e84afbd3f7d6820020` | v4.4.0                  | `git ls-remote https://github.com/actions/setup-node refs/tags/v4.4.0`       |
| `actions/upload-artifact`               | `ea165f8d65b6e75b540449e92b4886f43607fa02` | v4.6.2                  | `git ls-remote https://github.com/actions/upload-artifact refs/tags/v4.6.2`  |
| `github/codeql-action/init` + `analyze` | `e0e3dcbcfb87d699a50135fa81515a2f98d6cb3a` | v3.39.5                 | `git ls-remote https://github.com/github/codeql-action refs/tags/v3.39.5`    |
| `actions/cache`                         | `5a3ec84eff668545956fd18022155c47e93e2684` | v4.2.3 (Trivy DB cache) | `git ls-remote --tags https://github.com/actions/cache.git refs/tags/v4.2.3` |

Each command prints `<sha>\t<ref>`; the left-hand SHA must equal the pin. Both
CodeQL steps must point at the **same** SHA — CodeQL refuses a run whose `init` and
`analyze` versions differ.

Verify all four in one go (any mismatch is visible immediately):

```bash
for spec in actions/checkout@v4.4.0 actions/setup-node@v4.4.0 \
            actions/upload-artifact@v4.6.2 github/codeql-action@v3.39.5; do
  repo="${spec%@*}" tag="${spec#*@}"
  printf '%-30s %s\n' "$repo@$tag" "$(git ls-remote "https://github.com/$repo" "refs/tags/$tag" | cut -f1)"
done
```

Container images used by CI are pinned by tag, not digest (`semgrep/semgrep`,
`aquasec/trivy:0.67.2`, `clamav/clamav:1.4`); moving them to digests is tracked in
`docs/security-checklist.md`.

Maintenance:

- Dependabot (`.github/dependabot.yml` → `github-actions`) opens a PR when a newer release
  exists and updates the SHA **and** the version comment, so the pin never silently rots.
- Reviewing an Actions bump means reading the diff between the two SHAs; if Dependabot
  ever proposes a SHA with no matching tag, treat it as a supply-chain incident.
- Container images used by CI (Semgrep, Trivy) are pinned by tag, not digest; moving them
  to digests is tracked in `docs/security-checklist.md`.
- A workflow that uses an unpinned action fails review — the same rule as an unpinned
  dependency in `package.json`.

## Step 4 additions

| Package                                             | Version | Why it is pinned here                                             |
| --------------------------------------------------- | ------- | ----------------------------------------------------------------- |
| `socket.io`                                         | 4.8.4   | Realtime transport; 4.8.4 pulls `ws` 8.23.1                       |
| `@nestjs/websockets` / `@nestjs/platform-socket.io` | 11.1.14 | Match the Nest 11.2 line already in use                           |
| `socket.io-client` (dev)                            | 4.8.4   | The realtime suite drives a real socket                           |
| `sharp`                                             | 0.35.6  | Re-encoding images; earlier releases carried libvips/libheif CVEs |
| `@types/multer` (dev)                               | 2.0.0   | Typing for the upload interceptor                                 |

`ws` is overridden to **8.23.1** repo-wide: 8.21.x has an unbounded-pong memory
exhaustion advisory (GHSA-37g9-w4hg-h9qr). Drop the override once `engine.io-client`
declares a fixed range.

## Supply chain

| Control                                                            | Where                                                |
| ------------------------------------------------------------------ | ---------------------------------------------------- |
| Exact pins + committed lockfile                                    | every `package.json`, `package-lock.json`            |
| `npm ci --ignore-scripts`                                          | `.github/workflows/ci.yml`, `Dockerfile`             |
| Blocking production audit                                          | `security.yml` → `dependencies` job                  |
| SBOM (CycloneDX) per build                                         | `security.yml` → uploaded artifact, 90-day retention |
| Dependabot (npm, actions, docker)                                  | `.github/dependabot.yml`                             |
| Secret scan (gitleaks), SAST (CodeQL, Semgrep), image scan (Trivy) | `security.yml`                                       |
| Signed commits + branch protection                                 | repository settings — see `security-checklist.md`    |
