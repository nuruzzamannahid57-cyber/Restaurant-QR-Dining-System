import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { Roles, RequireStepUp } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { ZodBody, parseOrThrow } from '../common/zod.pipe';
import { Paginated } from '@qrdining/shared';
import { UsersService } from './users.service';
import {
  CreateUserBody,
  createUserSchema,
  ListUsersQuery,
  listUsersQuerySchema,
  resetUserPasswordSchema,
  ResetUserPasswordBody,
  UpdateUserBody,
  updateUserSchema,
} from './dto';
import { StaffUserView } from './user.view';
import { z } from 'zod';

const idSchema = z.string().uuid();

/** Staff administration. Every mutation needs a step-up token (D-09) and is audited. */
@Controller('admin/users')
@Roles('ADMIN')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @RateLimit({
    name: 'admin.users.list',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async list(@Query() raw: Record<string, string>): Promise<Paginated<StaffUserView>> {
    const query: ListUsersQuery = parseOrThrow(listUsersQuerySchema, raw);
    return this.users.list(query);
  }

  @Post()
  @HttpCode(201)
  @RequireStepUp('USER_MANAGEMENT')
  @RateLimit({
    name: 'admin.users.create',
    primary: { scope: 'account', burst: 10, windowSeconds: 300 },
  })
  async create(
    @Body(new ZodBody(createUserSchema)) body: CreateUserBody,
    @Req() request: RequestWithUser,
  ): Promise<StaffUserView> {
    return this.users.create(actorOf(request), body);
  }

  @Get(':id')
  @RateLimit({
    name: 'admin.users.get',
    primary: { scope: 'account', burst: 120, windowSeconds: 60 },
  })
  async get(@Param('id', new ParseUUIDPipe()) id: string): Promise<StaffUserView> {
    return this.users.get(id);
  }

  @Patch(':id')
  @RequireStepUp('USER_MANAGEMENT')
  @RateLimit({
    name: 'admin.users.update',
    primary: { scope: 'account', burst: 20, windowSeconds: 300 },
  })
  async update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodBody(updateUserSchema)) body: UpdateUserBody,
    @Req() request: RequestWithUser,
  ): Promise<StaffUserView> {
    return this.users.update(actorOf(request), id, body);
  }

  @Post(':id/mfa/reset')
  @HttpCode(200)
  @RequireStepUp('USER_MANAGEMENT')
  @RateLimit({
    name: 'admin.users.mfa_reset',
    primary: { scope: 'account', burst: 5, windowSeconds: 300 },
  })
  async resetMfa(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() request: RequestWithUser,
  ): Promise<StaffUserView> {
    return this.users.resetMfa(actorOf(request), id);
  }

  @Post(':id/password-reset')
  @HttpCode(204)
  @RequireStepUp('USER_MANAGEMENT')
  @RateLimit({
    name: 'admin.users.password_reset',
    primary: { scope: 'account', burst: 5, windowSeconds: 300 },
  })
  async resetPassword(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodBody(resetUserPasswordSchema)) body: ResetUserPasswordBody,
    @Req() request: RequestWithUser,
  ): Promise<void> {
    await this.users.resetPassword(actorOf(request), id, body.newPassword);
  }

  @Post(':id/unlock')
  @HttpCode(200)
  @RequireStepUp('USER_MANAGEMENT')
  @RateLimit({
    name: 'admin.users.unlock',
    primary: { scope: 'account', burst: 20, windowSeconds: 300 },
  })
  async unlock(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() request: RequestWithUser,
  ): Promise<StaffUserView> {
    return this.users.unlock(actorOf(request), id);
  }

  @Get(':id/sessions')
  @RateLimit({
    name: 'admin.users.sessions',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async sessions(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.users.sessions(id);
  }
}

function actorOf(request: RequestWithUser): { id: string; role: 'ADMIN' } {
  // RolesGuard has already proven the role; the assertion keeps the service
  // signature honest without re-querying.
  return { id: request.user!.id, role: 'ADMIN' };
}

export { idSchema };
