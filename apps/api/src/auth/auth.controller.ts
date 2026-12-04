import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { AppConfigService } from '../config/config.module';
import { currentContext } from '../common/request-context';
import { setCookie, clearCookie } from '../common/cookies';
import { ZodBody } from '../common/zod.pipe';
import { AllowChallengeToken, Public, Roles, SkipCsrf } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { AuthService, IssuedSession, RequestMeta, SessionView } from './auth.service';
import {
  ChangePasswordBody,
  changePasswordSchema,
  LoginBody,
  loginSchema,
  MfaConfirmBody,
  mfaConfirmSchema,
  MfaVerifyBody,
  mfaVerifySchema,
  StepUpBody,
  stepUpSchema,
} from './dto';
import {
  CSRF_COOKIE,
  REFRESH_COOKIE_INSECURE,
  REFRESH_COOKIE_PATH,
  REFRESH_COOKIE_SECURE,
} from './auth.constants';
import { StaffUserView } from '../users/user.view';

/**
 * Staff authentication endpoints (openapi.yaml → Staff auth).
 *
 * The controller does plumbing — cookies, status codes — and delegates every
 * decision to `AuthService`, so the security rules live in one testable layer.
 */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: AppConfigService,
  ) {}

  private get refreshCookieName(): string {
    return this.config.all.cookieSecure ? REFRESH_COOKIE_SECURE : REFRESH_COOKIE_INSECURE;
  }

  private meta(request: RequestWithUser): RequestMeta {
    const userAgent = request.headers['user-agent'];
    return {
      ip: currentContext()?.clientIp ?? null,
      userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 255) : null,
    };
  }

  /**
   * Persist the session: refresh token in an httpOnly `__Host-` cookie, CSRF
   * token in a readable one, access token only in the body (kept in memory by
   * the client, never in localStorage).
   */
  private applySession(response: Response, session: IssuedSession): Record<string, unknown> {
    const maxAge = Math.max(
      0,
      Math.floor((session.refreshExpiresAt.getTime() - Date.now()) / 1000),
    );
    setCookie(response, this.refreshCookieName, session.refreshToken, {
      httpOnly: true,
      secure: this.config.all.cookieSecure,
      sameSite: this.config.all.cookieSameSite,
      // Scoped to /auth: the long-lived credential is never attached to menu,
      // order or staff traffic, so an XSS or a mis-scoped fetch cannot replay it.
      path: REFRESH_COOKIE_PATH,
      maxAgeSeconds: maxAge,
    });
    setCookie(response, CSRF_COOKIE, session.csrfToken, {
      httpOnly: false,
      secure: this.config.all.cookieSecure,
      sameSite: this.config.all.cookieSameSite,
      path: '/',
      maxAgeSeconds: maxAge,
    });
    return {
      accessToken: session.accessToken,
      expiresIn: session.expiresIn,
      csrfToken: session.csrfToken,
      user: session.user,
      stepUpRequired: false,
    };
  }

  @Post('login')
  @Public()
  @SkipCsrf()
  @RateLimit({
    name: 'auth.login',
    primary: { scope: 'account_ip', burst: 5, windowSeconds: 300 },
    offSite: { scope: 'ip', burst: 10, windowSeconds: 300 },
    venue: { scope: 'ip', burst: 20, windowSeconds: 60 },
  })
  async login(
    @Body(new ZodBody(loginSchema)) body: LoginBody,
    @Req() request: RequestWithUser,
    @Res({ passthrough: true }) response: Response,
  ): Promise<Record<string, unknown>> {
    const outcome = await this.auth.login(body, this.meta(request));
    if (outcome.kind === 'challenge') {
      response.status(202);
      return {
        mfaRequired: true,
        challengeId: outcome.challengeId,
        expiresAt: outcome.expiresAt.toISOString(),
        mfaEnrolmentRequired: outcome.enrolmentRequired,
        mfaGraceEndsAt: outcome.graceEndsAt ? outcome.graceEndsAt.toISOString() : null,
      };
    }
    return this.applySession(response, outcome.session);
  }

  @Post('mfa/verify')
  @Public()
  @SkipCsrf()
  @HttpCode(200)
  @RateLimit({
    name: 'auth.mfa_verify',
    primary: { scope: 'account_ip', burst: 5, windowSeconds: 300 },
    offSite: { scope: 'ip', burst: 10, windowSeconds: 300 },
    venue: { scope: 'ip', burst: 20, windowSeconds: 60 },
  })
  async verifyMfa(
    @Body(new ZodBody(mfaVerifySchema)) body: MfaVerifyBody,
    @Req() request: RequestWithUser,
    @Res({ passthrough: true }) response: Response,
  ): Promise<Record<string, unknown>> {
    const session = await this.auth.verifyMfa(body, this.meta(request));
    return this.applySession(response, session);
  }

  /**
   * Enrolment runs on the challenge token issued by a 202 login, so a brand-new
   * account can finish setup before it has a session. Bearer-only → no CSRF.
   */
  @Post('mfa/enroll')
  @AllowChallengeToken()
  @SkipCsrf()
  @HttpCode(200)
  @RateLimit({
    name: 'auth.mfa_enroll',
    primary: { scope: 'account', burst: 5, windowSeconds: 600 },
  })
  async enroll(
    @Req() request: RequestWithUser,
  ): Promise<{ otpauthUri: string; expiresAt: string }> {
    const result = await this.auth.startEnrolment(request.user!.id);
    return { otpauthUri: result.otpauthUri, expiresAt: result.expiresAt.toISOString() };
  }

  @Post('mfa/confirm')
  @AllowChallengeToken()
  @SkipCsrf()
  @HttpCode(200)
  @RateLimit({
    name: 'auth.mfa_confirm',
    primary: { scope: 'account', burst: 10, windowSeconds: 600 },
  })
  async confirm(
    @Body(new ZodBody(mfaConfirmSchema)) body: MfaConfirmBody,
    @Req() request: RequestWithUser,
  ): Promise<{ recoveryCodes: string[] }> {
    return this.auth.confirmEnrolment(request.user!.id, body.code);
  }

  @Post('step-up')
  @HttpCode(200)
  @RateLimit({ name: 'auth.step_up', primary: { scope: 'account', burst: 5, windowSeconds: 300 } })
  async stepUp(
    @Body(new ZodBody(stepUpSchema)) body: StepUpBody,
    @Req() request: RequestWithUser,
  ): Promise<Record<string, unknown>> {
    const result = await this.auth.stepUp(request.user!.id, body);
    return {
      stepUpToken: result.stepUpToken,
      expiresIn: result.expiresIn,
      purpose: result.purpose,
    };
  }

  /**
   * Public by design: a browser whose access token has expired must still be able
   * to rotate. The refresh cookie is the credential, and CSRF applies.
   */
  @Post('refresh')
  @Public()
  @HttpCode(200)
  @RateLimit({
    name: 'auth.refresh',
    primary: { scope: 'session_ip', burst: 30, windowSeconds: 60 },
    offSite: { scope: 'ip', burst: 30, windowSeconds: 60 },
    venue: { scope: 'ip', burst: 120, windowSeconds: 60 },
  })
  async refresh(
    @Req() request: RequestWithUser,
    @Res({ passthrough: true }) response: Response,
  ): Promise<Record<string, unknown>> {
    const raw = request.cookies?.[this.refreshCookieName];
    const session = await this.auth.refresh(raw, this.meta(request));
    return this.applySession(response, session);
  }

  @Post('logout')
  @Public()
  @HttpCode(204)
  @RateLimit({ name: 'auth.logout', primary: { scope: 'ip', burst: 30, windowSeconds: 60 } })
  async logout(
    @Req() request: RequestWithUser,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    const raw = request.cookies?.[this.refreshCookieName];
    await this.auth.logout(raw, null);
    clearCookie(response, this.refreshCookieName, {
      secure: this.config.all.cookieSecure,
      sameSite: this.config.all.cookieSameSite,
      path: REFRESH_COOKIE_PATH,
    });
    clearCookie(response, CSRF_COOKIE, {
      secure: this.config.all.cookieSecure,
      sameSite: this.config.all.cookieSameSite,
      path: '/',
    });
  }

  /** Log out everywhere: revokes every refresh family of this account. */
  @Delete('sessions')
  @HttpCode(204)
  @RateLimit({
    name: 'auth.sessions.revoke_all',
    primary: { scope: 'account', burst: 5, windowSeconds: 300 },
  })
  async revokeAllSessions(
    @Req() request: RequestWithUser,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.auth.logoutAll(request.user!.id);
    clearCookie(response, this.refreshCookieName, {
      secure: this.config.all.cookieSecure,
      sameSite: this.config.all.cookieSameSite,
      path: REFRESH_COOKIE_PATH,
    });
    clearCookie(response, CSRF_COOKIE, {
      secure: this.config.all.cookieSecure,
      sameSite: this.config.all.cookieSameSite,
      path: '/',
    });
  }

  @Get('sessions')
  @Roles()
  @RateLimit({
    name: 'auth.sessions.list',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async sessions(@Req() request: RequestWithUser): Promise<{ data: SessionView[] }> {
    const cookies = (request as Request & { cookies?: Record<string, string> }).cookies ?? {};
    const data = await this.auth.listSessions(request.user!.id, cookies[this.refreshCookieName]);
    return { data };
  }

  @Delete('sessions/:id')
  @Roles()
  @HttpCode(204)
  @RateLimit({
    name: 'auth.sessions.revoke',
    primary: { scope: 'account', burst: 10, windowSeconds: 60 },
  })
  async revokeSession(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Req() request: RequestWithUser,
  ): Promise<void> {
    await this.auth.revokeSession(request.user!.id, id);
  }

  @Get('me')
  @Roles()
  async me(@Req() request: RequestWithUser): Promise<StaffUserView> {
    return this.auth.me(request.user!.id);
  }

  @Post('password')
  @HttpCode(204)
  @RateLimit({ name: 'auth.password', primary: { scope: 'account', burst: 5, windowSeconds: 600 } })
  async changePassword(
    @Body(new ZodBody(changePasswordSchema)) body: ChangePasswordBody,
    @Req() request: RequestWithUser,
  ): Promise<void> {
    await this.auth.changePassword(request.user!.id, body);
  }
}
