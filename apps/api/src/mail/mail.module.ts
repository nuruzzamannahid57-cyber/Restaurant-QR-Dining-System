import { Global, Module } from '@nestjs/common';
import { AppConfigService } from '../config/config.module';
import type { AppConfig } from '../config/env.schema';
import { MAILER, MailerPort } from './mailer.port';
import { RecordingMailer } from './recording.mailer';
import { SmtpMailer } from './smtp.mailer';

/**
 * Transport selection, from the validated configuration only (D-39).
 *
 * The environment has already decided the transport before this factory runs, so
 * these are assertions rather than policy — but they exist because the failure mode
 * they prevent (a production process quietly delivering to a recorder that throws
 * mail away) is silent: guests would simply never receive a bill, and nothing would
 * be red.
 */
export function createMailer(config: AppConfig): MailerPort {
  const mail = config.mail;

  if (mail.transport === 'recording') {
    if (config.isProduction) {
      throw new Error('the recording mailer is a test double and cannot be bound in production');
    }
    return new RecordingMailer(config.nodeEnv === 'test');
  }

  if (!mail.smtp) {
    throw new Error('MAIL_TRANSPORT=smtp but no SMTP configuration was loaded');
  }
  return new SmtpMailer(mail.smtp);
}

@Global()
@Module({
  providers: [
    {
      provide: MAILER,
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => createMailer(config.all),
    },
  ],
  exports: [MAILER],
})
export class MailModule {}
