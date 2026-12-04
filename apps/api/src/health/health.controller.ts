import { Controller, Get, Inject, Res } from '@nestjs/common';
import { Response } from 'express';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { Public } from '../security/decorators';

@Controller('health')
export class HealthController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Liveness: the process is up. Never touches a dependency. */
  @Get('live')
  @Public()
  live(): { status: 'ok'; uptimeSeconds: number } {
    return { status: 'ok', uptimeSeconds: Math.floor(process.uptime()) };
  }

  /** Readiness: the API can serve traffic, including persistence. */
  @Get('ready')
  @Public()
  async ready(@Res({ passthrough: true }) response: Response): Promise<Record<string, unknown>> {
    let database = false;
    try {
      database = await this.db.lifecycle.ping();
    } catch {
      database = false;
    }
    const ok = database;
    if (!ok) response.status(503);
    return { status: ok ? 'ok' : 'degraded', checks: { database }, driver: this.db.driver };
  }
}
