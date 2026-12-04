import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import { Request } from 'express';
import { ZodBody } from '../common/zod.pipe';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { Public, SkipCsrf } from '../security/decorators';
import { TrafficService } from '../traffic/traffic.service';
import {
  ActivateBody,
  activateSchema,
  SeatingRequestBody,
  seatingRequestSchema,
} from './floor.dto';
import { SESSION_TOKEN_HEADER } from './floor.constants';
import { SessionsService } from './sessions.service';

/**
 * The guest surface. Everything here is addressed by the table's QR token and
 * authenticated — after activation — by the session token the guest holds. No
 * route accepts a session id, table id or user id from the body, so there is
 * nothing to tamper with.
 */
@Controller()
@Public()
export class GuestController {
  constructor(
    private readonly sessions: SessionsService,
    private readonly traffic: TrafficService,
  ) {}

  @Get('t/:token')
  @RateLimit({
    name: 'guest.bootstrap',
    primary: { scope: 'ip', burst: 120, windowSeconds: 60 },
    offSite: { scope: 'ip', burst: 60, windowSeconds: 60 },
  })
  async bootstrap(@Param('token') token: string) {
    return this.sessions.bootstrap(token);
  }

  @Post('t/:token/activate')
  @HttpCode(200)
  @SkipCsrf()
  @RateLimit({
    name: 'guest.activate',
    primary: { scope: 'ip', burst: 10, windowSeconds: 300 },
    offSite: { scope: 'ip', burst: 5, windowSeconds: 600 },
  })
  async activate(
    @Param('token') token: string,
    @Body(new ZodBody(activateSchema)) body: ActivateBody,
    @Req() request: Request,
  ) {
    const { ip } = this.traffic.resolve(request);
    return this.sessions.activateByPin(token, body.pin, {
      ip,
      deviceFingerprint: body.deviceFingerprint ?? null,
    });
  }

  @Post('t/:token/seating-request')
  @HttpCode(202)
  @SkipCsrf()
  @RateLimit({
    name: 'guest.seating_request',
    primary: { scope: 'ip', burst: 5, windowSeconds: 600 },
    offSite: { scope: 'ip', burst: 3, windowSeconds: 900 },
  })
  async requestSeating(
    @Param('token') token: string,
    @Body(new ZodBody(seatingRequestSchema)) body: SeatingRequestBody,
    @Req() request: Request,
  ) {
    const { ip } = this.traffic.resolve(request);
    return this.sessions.requestSeating(token, body, {
      ip,
      deviceFingerprint: body.deviceFingerprint,
    });
  }

  @Get('sessions/current')
  @RateLimit({
    name: 'guest.session_current',
    primary: { scope: 'ip', burst: 240, windowSeconds: 60 },
  })
  async current(@Headers(SESSION_TOKEN_HEADER) sessionToken?: string) {
    return this.sessions.current(sessionToken);
  }
}
