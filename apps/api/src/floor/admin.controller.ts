import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ZodBody } from '../common/zod.pipe';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { RequireStepUp, Roles } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import {
  CreateTableBody,
  UpdateTableBody,
  createTableSchema,
  updateTableSchema,
} from './floor.dto';
import { AdminActor, TablesService } from './tables.service';

/**
 * Table administration. Rotating or revoking a QR changes what every printed card
 * in the venue resolves to, so it requires a step-up token (D-09) and is audited.
 */
@Controller('admin/tables')
@Roles('ADMIN')
export class AdminTablesController {
  constructor(private readonly tables: TablesService) {}

  @Get()
  @RateLimit({
    name: 'admin.tables.list',
    primary: { scope: 'account', burst: 120, windowSeconds: 60 },
  })
  async list() {
    const rows = await this.tables.list();
    return {
      data: rows.map((table) => ({
        id: table.id,
        number: table.number,
        label: table.label,
        status: table.status,
        isActive: table.isActive,
        tokenIssuedAt: table.tokenIssuedAt,
        tokenRevokedAt: table.tokenRevokedAt,
      })),
    };
  }

  @Post()
  @HttpCode(201)
  @RequireStepUp('SETTINGS')
  @RateLimit({
    name: 'admin.tables.create',
    primary: { scope: 'account', burst: 10, windowSeconds: 300 },
  })
  async create(
    @Body(new ZodBody(createTableSchema)) body: CreateTableBody,
    @Req() request: RequestWithUser,
  ) {
    const table = await this.tables.create(body, actorOf(request));
    // The QR token is shown once here; afterwards it is only re-readable by rotating.
    return { id: table.id, number: table.number, label: table.label, token: table.token };
  }

  @Patch(':id')
  @RequireStepUp('SETTINGS')
  @RateLimit({
    name: 'admin.tables.update',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodBody(updateTableSchema)) body: UpdateTableBody,
    @Req() request: RequestWithUser,
  ) {
    const table = await this.tables.update(id, body, actorOf(request));
    return { id: table.id, number: table.number, label: table.label, isActive: table.isActive };
  }

  @Post(':id/rotate-token')
  @HttpCode(200)
  @RequireStepUp('TOKEN_ROTATION')
  @RateLimit({
    name: 'admin.tables.rotate',
    primary: { scope: 'account', burst: 10, windowSeconds: 300 },
  })
  async rotate(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: RequestWithUser) {
    return this.tables.rotateToken(id, actorOf(request));
  }

  @Post(':id/revoke-token')
  @HttpCode(200)
  @RequireStepUp('TOKEN_ROTATION')
  @RateLimit({
    name: 'admin.tables.revoke',
    primary: { scope: 'account', burst: 10, windowSeconds: 300 },
  })
  async revoke(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: RequestWithUser) {
    const table = await this.tables.revokeToken(id, actorOf(request));
    return { id: table.id, tokenRevokedAt: table.tokenRevokedAt };
  }
}

function actorOf(request: RequestWithUser): AdminActor {
  return { id: request.user!.id, role: request.user!.role };
}
