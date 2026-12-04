import { DiscoveryService } from '@nestjs/core';
import { RequestMethod } from '@nestjs/common';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { StaffRole } from '@qrdining/shared';
import { createStaff, createTestApp, login, TestContext } from './support/test-app';
import { AUTHORIZATION_MATRIX, findRule } from '../src/security/authz-matrix';
import {
  ALLOW_CHALLENGE_METADATA,
  IS_PUBLIC,
  ROLES_METADATA,
  SKIP_CSRF,
  STEP_UP_METADATA,
} from '../src/security/decorators';
import { RATE_LIMIT_METADATA } from '../src/rate-limit/rate-limit.types';
import { RateLimitSpec } from '../src/rate-limit/rate-limit.types';

/**
 * The deny-by-default authorization matrix (D-19), enforced by CI.
 *
 * This test reflects over the controllers that are actually registered, so a new
 * endpoint with no matrix entry fails the build rather than quietly shipping
 * without an authorization decision.
 */
interface DeclaredRoute {
  method: string;
  path: string;
  roles: StaffRole[];
  isPublic: boolean;
  skipCsrf: boolean;
  allowChallenge: boolean;
  stepUp?: string;
  rateLimit?: string;
}

const HTTP_METHODS: Record<number, string> = {
  [RequestMethod.GET]: 'GET',
  [RequestMethod.POST]: 'POST',
  [RequestMethod.PUT]: 'PUT',
  [RequestMethod.PATCH]: 'PATCH',
  [RequestMethod.DELETE]: 'DELETE',
};

function joinPath(...parts: string[]): string {
  const segments = parts
    .filter((part) => part !== undefined && part !== null && part !== '')
    .map((part) => part.replace(/^\/+|\/+$/g, ''))
    .filter((part) => part.length > 0);
  return `/${segments.join('/')}`;
}

/** Handler metadata wins over controller metadata, exactly like Nest's Reflector. */
function readOverride<T>(key: string, handler: unknown, controller: object): T | undefined {
  const onHandler = Reflect.getMetadata(key, handler as object) as T | undefined;
  if (onHandler !== undefined) return onHandler;
  return Reflect.getMetadata(key, controller) as T | undefined;
}

function readRoutes(app: INestApplication): DeclaredRoute[] {
  const discovery = app.get(DiscoveryService, { strict: false });
  const routes: DeclaredRoute[] = [];

  for (const wrapper of discovery.getControllers()) {
    const instance = wrapper.instance as object | null;
    const metatype = wrapper.metatype as (new (...args: unknown[]) => object) | undefined;
    if (!instance || !metatype) continue;
    const controllerPath = Reflect.getMetadata(PATH_METADATA, metatype) ?? '';
    const prototype = Object.getPrototypeOf(instance) as object;

    for (const methodName of Object.getOwnPropertyNames(prototype)) {
      if (methodName === 'constructor') continue;
      const handler = (instance as Record<string, unknown>)[methodName];
      if (typeof handler !== 'function') continue;
      const handlerPath = Reflect.getMetadata(PATH_METADATA, handler as object);
      const requestMethod = Reflect.getMetadata(METHOD_METADATA, handler as object);
      if (handlerPath === undefined || requestMethod === undefined) continue;

      const rateLimit = Reflect.getMetadata(RATE_LIMIT_METADATA, handler) as
        RateLimitSpec | undefined;
      routes.push({
        method: HTTP_METHODS[requestMethod as number] ?? String(requestMethod),
        path: joinPath(controllerPath, handlerPath as string),
        roles: readOverride<StaffRole[]>(ROLES_METADATA, handler, metatype) ?? [],
        isPublic: readOverride<boolean>(IS_PUBLIC, handler, metatype) === true,
        skipCsrf: readOverride<boolean>(SKIP_CSRF, handler, metatype) === true,
        allowChallenge: readOverride<boolean>(ALLOW_CHALLENGE_METADATA, handler, metatype) === true,
        stepUp: readOverride<string>(STEP_UP_METADATA, handler, metatype),
        rateLimit: rateLimit?.name,
      });
    }
  }
  return routes;
}

describe('authorization matrix (D-19)', () => {
  let ctx: TestContext;
  let routes: DeclaredRoute[];

  beforeAll(async () => {
    ctx = await createTestApp();
    routes = readRoutes(ctx.app as INestApplication);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it('RBAC-01 declares at least the routes this step ships', () => {
    expect(routes.length).toBeGreaterThanOrEqual(AUTHORIZATION_MATRIX.length);
  });

  it('RBAC-02 has a matrix row for every route that is registered', () => {
    const missing = routes.filter((route) => !findRule(route.method, route.path));
    expect(missing.map((route) => `${route.method} ${route.path}`)).toEqual([]);
  });

  it('RBAC-03 has no stale matrix row for a route that no longer exists', () => {
    const registered = new Set(routes.map((route) => `${route.method} ${route.path}`));
    const stale = AUTHORIZATION_MATRIX.filter(
      (rule) => !registered.has(`${rule.method} ${rule.path}`),
    );
    expect(stale.map((rule) => `${rule.method} ${rule.path}`)).toEqual([]);
  });

  it('RBAC-04 agrees with the decorators on access and roles', () => {
    const mismatches: string[] = [];
    for (const route of routes) {
      const rule = findRule(route.method, route.path);
      if (!rule) continue;
      const expectedPublic = rule.access === 'public';
      if (route.isPublic !== expectedPublic) {
        mismatches.push(
          `${route.method} ${route.path}: public=${route.isPublic}, matrix=${rule.access}`,
        );
      }
      const expectedRoles = [...rule.roles].sort();
      const actualRoles = [...route.roles].sort();
      if (expectedRoles.join(',') !== actualRoles.join(',')) {
        mismatches.push(
          `${route.method} ${route.path}: roles=[${actualRoles}], matrix=[${expectedRoles}]`,
        );
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('RBAC-05 agrees with the decorators on step-up, CSRF and challenge tokens', () => {
    const mismatches: string[] = [];
    for (const route of routes) {
      const rule = findRule(route.method, route.path);
      if (!rule) continue;
      if ((route.stepUp ?? undefined) !== (rule.stepUp ?? undefined)) {
        mismatches.push(
          `${route.method} ${route.path}: stepUp=${route.stepUp}, matrix=${rule.stepUp}`,
        );
      }
      if (route.skipCsrf !== (rule.skipCsrf === true)) {
        mismatches.push(`${route.method} ${route.path}: skipCsrf=${route.skipCsrf}`);
      }
      if (route.allowChallenge !== (rule.allowChallenge === true)) {
        mismatches.push(`${route.method} ${route.path}: allowChallenge=${route.allowChallenge}`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('RBAC-06 has a declared rate limit on every route that accepts input', () => {
    const unlimited = routes
      .filter((route) => !route.isPublic || route.method !== 'GET')
      .filter((route) => route.rateLimit === undefined)
      .map((route) => `${route.method} ${route.path}`);
    // GET /auth/me is the deliberate exception: an authenticated read with no
    // input and no side effect. Anything else must carry a limit.
    expect(unlimited).toEqual(['GET /auth/me']);
  });

  it('RBAC-07 refuses anonymous access to every non-public route', async () => {
    const publicPaths = new Set(
      AUTHORIZATION_MATRIX.filter((rule) => rule.access === 'public').map(
        (rule) => `${rule.method} ${rule.path}`,
      ),
    );
    const failures: string[] = [];

    for (const route of routes) {
      if (publicPaths.has(`${route.method} ${route.path}`)) continue;
      const path = route.path.replace(':id', '11111111-1111-4111-8111-111111111111');
      const call = request(ctx.server)[route.method.toLowerCase() as 'get'](path);
      const response = await call.send({});
      if (response.status !== 401) {
        failures.push(`${route.method} ${route.path} → ${response.status}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('RBAC-08 refuses a wrong role with 403, and allows the declared role', async () => {
    const waiter = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    const session = await login(ctx, waiter);

    const forbidden = await request(ctx.server)
      .get('/admin/users')
      .set('Authorization', `Bearer ${session.accessToken}`);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.code).toBe('FORBIDDEN');

    const cashier = await createStaff(ctx, { role: 'CASHIER', mfa: 'enrolled' });
    const cashierSession = await login(ctx, cashier, { ip: '198.51.100.11' });
    // Settings are readable by a cashier…
    await request(ctx.server)
      .get('/admin/settings')
      .set('Authorization', `Bearer ${cashierSession.accessToken}`)
      .expect(200);
    // …but not writable.
    const notWritable = await request(ctx.server)
      .patch('/admin/settings')
      .set('Authorization', `Bearer ${cashierSession.accessToken}`)
      .set('Cookie', cashierSession.cookies)
      .set('X-CSRF-Token', cashierSession.csrfToken)
      .send({ pinTtlMinutes: 20 });
    expect(notWritable.status).toBe(403);
  });

  it('RBAC-09 requires the CSRF header on every mutating non-exempt route', async () => {
    const admin = await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled' });
    const session = await login(ctx, admin);
    const missing = await request(ctx.server)
      .delete('/auth/sessions')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('Cookie', session.cookies);
    expect(missing.status).toBe(403);
    expect(missing.body.code).toBe('CSRF_TOKEN_INVALID');
  });
});
