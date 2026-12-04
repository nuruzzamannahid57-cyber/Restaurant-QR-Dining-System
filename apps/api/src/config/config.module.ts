import { Global, Injectable, Module } from '@nestjs/common';
import { AppConfig, ConfigValidationError, loadConfig } from './env.schema';

/**
 * Typed, validated configuration. Nothing else in the codebase reads
 * `process.env`: one parse at boot, and a missing secret is a startup failure
 * rather than a runtime surprise.
 */
@Injectable()
export class AppConfigService {
  private readonly value: AppConfig;

  constructor(config?: AppConfig) {
    this.value = config ?? loadConfig();
  }

  get all(): AppConfig {
    return this.value;
  }

  get isProduction(): boolean {
    return this.value.isProduction;
  }

  get nodeEnv(): AppConfig['nodeEnv'] {
    return this.value.nodeEnv;
  }
}

/** Boot-time factory so a bad environment throws before the HTTP server listens. */
export function createConfigProvider(): AppConfigService {
  try {
    return new AppConfigService(loadConfig());
  } catch (error) {
    if (error instanceof ConfigValidationError) {
      // Deliberately printed to stderr, not through the logger: the logger needs
      // configuration that just failed validation.

      console.error(error.message);
      process.exitCode = 78; // EX_CONFIG
    }
    throw error;
  }
}

@Global()
@Module({
  providers: [{ provide: AppConfigService, useFactory: createConfigProvider }],
  exports: [AppConfigService],
})
export class ConfigModule {}
