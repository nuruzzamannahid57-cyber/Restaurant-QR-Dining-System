import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ZodBody, parseOrThrow } from '../common/zod.pipe';
import { z } from 'zod';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { Roles } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import { AdminActor } from './tables.service';
import { SessionsService } from './sessions.service';
import { TablesService } from './tables.service';
import { tableIdSchema } from './floor.dto';

const closeSessionSchema = z
  .object({
    sessionId: z.string().uuid(),
    reason: z.string().trim().min(3).max(120),
  })
  .strict();

/**
 * The waiter/cashier console: see the floor, seat a party, hand out a PIN, close a
 * table. Anyone on staff may do this — it is routine service work, not finance.
 */
@Controller('staff')
@Roles('WAITER', 'CASHIER', 'ADMIN')
export class StaffFloorController {
  constructor(
    private readonly tables: TablesService,
    private readonly sessions: SessionsService,
  ) {}

  @Get('tables')
  @RateLimit({ name: 'staff.floor', primary: { scope: 'account', burst: 120, windowSeconds: 60 } })
  async floor() {
    return { data: await this.tables.floor() };
  }

  @Post('tables/:id/open')
  @HttpCode(201)
  @RateLimit({
    name: 'staff.session_open',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async open(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: RequestWithUser) {
    return this.sessions.openByStaff(id, actorOf(request));
  }

  @Post('tables/:id/activation-pin')
  @HttpCode(201)
  @RateLimit({
    name: 'staff.pin_issue',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async issuePin(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: RequestWithUser) {
    const { pin, expiresAt, sessionId } = await this.sessions.issuePin(id, actorOf(request));
    // The PIN is returned exactly once, to the staff member who asked for it.
    return { sessionId, pin, expiresAt };
  }

  @Post('tables/:id/close')
  @HttpCode(200)
  @RateLimit({
    name: 'staff.session_close',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async close(
    @Body(new ZodBody(closeSessionSchema)) body: { sessionId: string; reason: string },
    @Req() request: RequestWithUser,
  ) {
    void parseOrThrow(tableIdSchema, body.sessionId);
    const session = await this.sessions.close(body.sessionId, actorOf(request), body.reason);
    return { id: session.id, status: session.status, closedAt: session.closedAt };
  }

  @Get('seating-requests')
  @RateLimit({
    name: 'staff.seating_list',
    primary: { scope: 'account', burst: 120, windowSeconds: 60 },
  })
  async seatingRequests() {
    return { data: await this.sessions.listSeatingRequests() };
  }

  @Post('seating-requests/:id/approve')
  @HttpCode(200)
  @RateLimit({
    name: 'staff.seating_approve',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async approve(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: RequestWithUser) {
    return this.sessions.approveSeatingRequest(id, actorOf(request));
  }

  @Post('seating-requests/:id/decline')
  @HttpCode(200)
  @RateLimit({
    name: 'staff.seating_decline',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async decline(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: RequestWithUser) {
    await this.sessions.declineSeatingRequest(id, actorOf(request));
    return { ok: true };
  }
}

function actorOf(request: RequestWithUser): AdminActor {
  return { id: request.user!.id, role: request.user!.role };
}
