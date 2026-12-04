import {
  Global,
  Inject,
  Injectable,
  Module,
  OnApplicationShutdown,
  Provider,
} from '@nestjs/common';
import { AppConfigService } from '../config/config.module';
import { Db } from './db.port';
import { MemoryDb } from './memory.db';
import { PrismaDb } from './prisma.db';

export const DB = Symbol('DATABASE');

export const DbProvider: Provider = {
  provide: DB,
  inject: [AppConfigService],
  useFactory: (config: AppConfigService): Db => {
    if (config.all.persistence === 'memory') {
      // Only reachable in development and tests: env validation refuses
      // PERSISTENCE=memory when NODE_ENV=production.
      return new MemoryDb();
    }
    if (!config.all.databaseUrl) {
      throw new Error('PERSISTENCE=prisma requires DATABASE_URL');
    }
    return new PrismaDb(config.all.databaseUrl);
  },
};

@Injectable()
export class DatabaseLifecycle implements OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: Db) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.lifecycle.disconnect();
  }
}

@Global()
@Module({
  providers: [DbProvider, DatabaseLifecycle],
  exports: [DB],
})
export class DatabaseModule {}
