import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { AppConfigService } from './config/config.module';
import { createLogger } from './logging/logger.module';

async function bootstrap(): Promise<void> {
  // Configuration is validated before anything else happens: a missing or weak
  // secret must stop the process, not produce a running-but-unsafe server.
  const bootLogger = createLogger({ level: process.env.LOG_LEVEL ?? 'info' });
  let app: NestExpressApplication;
  try {
    app = await NestFactory.create<NestExpressApplication>(AppModule, {
      bodyParser: false,
      logger: false,
    });
  } catch (error) {
    bootLogger.fatal(
      { err: { name: (error as Error).name, message: (error as Error).message } },
      'failed to start',
    );
    process.exit(1);
  }

  const config = app.get(AppConfigService);
  const logger = createLogger({ level: config.all.logLevel, env: config.nodeEnv });
  configureApp(app, config);

  await app.listen(config.all.port, '0.0.0.0');
  logger.info(
    {
      port: config.all.port,
      env: config.nodeEnv,
      persistence: config.all.persistence,
      trustProxyHops: config.all.trustedProxyHops,
    },
    'api listening',
  );

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'shutting down');
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    logger.error(
      { reason: reason instanceof Error ? reason.name : typeof reason },
      'unhandled rejection',
    );
  });
}

void bootstrap();
