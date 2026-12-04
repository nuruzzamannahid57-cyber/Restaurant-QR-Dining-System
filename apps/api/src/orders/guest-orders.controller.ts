import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { SESSION_TOKEN_HEADER } from '../floor/floor.constants';
import { SessionsService } from '../floor/sessions.service';
import { ZodBody } from '../common/zod.pipe';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { Public, SkipCsrf } from '../security/decorators';
import { CreateOrderBody, WaiterCallBody, createOrderSchema, waiterCallSchema } from './orders.dto';
import { OrdersService } from './orders.service';
import { WaiterCallsService } from './waiter-calls.service';

/**
 * Guest ordering. The session token is the only authority: the table and the
 * session come from it, and no route accepts either as a parameter.
 */
@Controller()
@Public()
export class GuestOrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly calls: WaiterCallsService,
    private readonly sessions: SessionsService,
  ) {}

  @Post('orders')
  @HttpCode(201)
  @SkipCsrf()
  @RateLimit({
    name: 'guest.order_place',
    primary: { scope: 'ip', burst: 10, windowSeconds: 60 },
    offSite: { scope: 'ip', burst: 5, windowSeconds: 60 },
  })
  async place(
    @Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined,
    @Body(new ZodBody(createOrderSchema)) body: CreateOrderBody,
  ) {
    const { session } = await this.sessions.requireSession(sessionToken);
    return this.orders.place(session.id, session.tableId, body);
  }

  @Get('orders/current')
  @RateLimit({ name: 'guest.order_list', primary: { scope: 'ip', burst: 120, windowSeconds: 60 } })
  async current(@Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined) {
    const { session } = await this.sessions.requireSession(sessionToken);
    return { data: await this.orders.listForSession(session.id) };
  }

  @Get('orders/:id')
  @RateLimit({ name: 'guest.order_get', primary: { scope: 'ip', burst: 120, windowSeconds: 60 } })
  async get(
    @Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    const { session } = await this.sessions.requireSession(sessionToken);
    return this.orders.getForSession(session.id, id);
  }

  @Post('waiter-calls')
  @HttpCode(201)
  @SkipCsrf()
  @RateLimit({
    name: 'guest.waiter_call',
    primary: { scope: 'ip', burst: 5, windowSeconds: 600 },
    offSite: { scope: 'ip', burst: 3, windowSeconds: 600 },
  })
  async callWaiter(
    @Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined,
    @Body(new ZodBody(waiterCallSchema)) body: WaiterCallBody,
  ) {
    const { session } = await this.sessions.requireSession(sessionToken);
    return this.calls.create(session.id, session.tableId, body);
  }

  @Get('waiter-calls/current')
  @RateLimit({
    name: 'guest.waiter_call_list',
    primary: { scope: 'ip', burst: 120, windowSeconds: 60 },
  })
  async myCalls(@Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined) {
    const { session } = await this.sessions.requireSession(sessionToken);
    return { data: await this.calls.listForSession(session.id) };
  }
}
