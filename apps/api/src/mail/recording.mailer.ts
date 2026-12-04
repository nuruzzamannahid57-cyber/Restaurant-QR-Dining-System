import { randomUUID } from 'node:crypto';
import { MailerPort, OutgoingMail, SentMail } from './mailer.port';

/**
 * The development/test mailer: it keeps what it was asked to send, so a test can
 * assert both *that* a mail was sent and *exactly* what headers it carried. No
 * SMTP dependency and no network — production plugs in a transactional provider
 * behind the same `MailerPort`.
 */
export class RecordingMailer implements MailerPort {
  readonly sent: OutgoingMail[] = [];

  async send(mail: OutgoingMail): Promise<SentMail> {
    this.sent.push(mail);
    return { messageId: `rec_${randomUUID()}` };
  }

  clear(): void {
    this.sent.length = 0;
  }
}
