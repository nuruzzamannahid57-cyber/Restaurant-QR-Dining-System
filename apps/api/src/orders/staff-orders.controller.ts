import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ZodBody } from '../common/zod.pipe';
import { AdminActor } from '../floor/tables.service';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { Roles } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import {
  AdjustEtaBody,
  OrderItemStatusBody,
  OrderStatusBody,
  adjustEtaSchema,
  orderItemStatusSchema,
  orderStatusSchema,
} from './orders.dto';
import { OrdersService } from './orders.service';
import { WaiterCallsService } from './waiter-calls.service';

/**
 * Kitchen and floor consoles.
 *
 * The role boundary is deliberate: the kitchen drives ACCEPTED → COOKING → READY,
 * waiters serve, and only the floor (waiter/cashier/admin) may cancel with a
 * reason. Everything else lives in `OrdersService.assertTransitionAllowed`.
 */
@Controller()
@Roles('KITCHEN', 'WAITER', 'CASHIER', 'ADMIN')
export class StaffOrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly calls: WaiterCallsService,
  ) {}

  @Get('kitchen/queue')
  @Roles('KITCHEN', 'WAITER', 'CASHIER', 'ADMIN')
  @RateLimit({
    name: 'kitchen.queue',
    primary: { scope: 'account', burst: 240, windowSeconds: 60 },
  })
  async queue() {
    return { data: await this.orders.kitchenQueue() };
  }

  @Get('staff/orders/:id')
  @RateLimit({
    name: 'staff.order_get',
    primary: { scope: 'account', burst: 240, windowSeconds: 60 },
  })
  async get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.orders.getForStaff(id);
  }

  @Post('staff/orders/:id/status')
  @HttpCode(200)
  @RateLimit({
    name: 'staff.order_status',
    primary: { scope: 'account', burst: 120, windowSeconds: 60 },
  })
  async status(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodBody(orderStatusSchema)) body: OrderStatusBody,
    @Req() request: RequestWithUser,
  ) {
    return this.orders.changeStatus(id, body, actorOf(request));
  }

  @Post('staff/orders/:id/items/:itemId/status')
  @HttpCode(200)
  @RateLimit({
    name: 'staff.order_item_status',
    primary: { scope: 'account', burst: 240, windowSeconds: 60 },
  })
  async itemStatus(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Body(new ZodBody(orderItemStatusSchema)) body: OrderItemStatusBody,
    @Req() request: RequestWithUser,
  ) {
    return this.orders.changeItemStatus(id, itemId, body, actorOf(request));
  }

  @Post('staff/orders/:id/eta')
  @HttpCode(200)
  @Roles('KITCHEN', 'ADMIN')
  @RateLimit({
    name: 'staff.order_eta',
    primary: { scope: 'account', burst: 120, windowSeconds: 60 },
  })
  async eta(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodBody(adjustEtaSchema)) body: AdjustEtaBody,
    @Req() request: RequestWithUser,
  ) {
    return this.orders.adjustEta(id, body, actorOf(request));
  }

  @Get('staff/waiter-calls')
  @RateLimit({
    name: 'staff.waiter_calls',
    primary: { scope: 'account', burst: 240, windowSeconds: 60 },
  })
  async openCalls() {
    return { data: await this.calls.listOpen() };
  }

  @Post('staff/waiter-calls/:id/ack')
  @HttpCode(200)
  @RateLimit({
    name: 'staff.waiter_call_ack',
    primary: { scope: 'account', burst: 120, windowSeconds: 60 },
  })
  async ack(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: RequestWithUser) {
    return this.calls.acknowledge(id, actorOf(request));
  }

  @Post('staff/waiter-calls/:id/done')
  @HttpCode(200)
  @RateLimit({
    name: 'staff.waiter_call_done',
    primary: { scope: 'account', burst: 120, windowSeconds: 60 },
  })
  async done(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: RequestWithUser) {
    return this.calls.complete(id, actorOf(request));
  }
}

function actorOf(request: RequestWithUser): AdminActor {
  return { id: request.user!.id, role: request.user!.role };
}
