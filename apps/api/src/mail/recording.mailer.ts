import { randomUUID } from 'node:crypto';
import { MailerPort, OutgoingMail, SentMail } from './mailer.port';

/**
 * The development/test mailer: it keeps what it was asked to send, so a test can
 * assert both *that* a mail was sent and *exactly* what headers it carried.
 *
 * It is a **test double**, and it behaves like one (D-39):
 *
 *  * it is not the default anywhere — the transport is named in the environment,
 *    and production refuses the value that selects this class;
 *  * it retains bodies and recipient addresses only when the application is in its
 *    `test` environment. A development machine that selects it on purpose gets a
 *    counter and nothing else: an address book of real guests must not quietly
 *    accumulate in a process that is not supposed to be storing them.
 */
export class RecordingMailer implements MailerPort {
  readonly provider = 'recording';
  private readonly outbox: OutgoingMail[] = [];
  private delivered = 0;

  constructor(private readonly retainBodies: boolean) {}

  /** Empty unless this instance was created for a test run. */
  get sent(): ReadonlyArray<OutgoingMail> {
    return this.retainBodies ? this.outbox : [];
  }

  /** How many messages the application asked to send, regardless of retention. */
  get count(): number {
    return this.delivered;
  }

  async send(mail: OutgoingMail): Promise<SentMail> {
    this.delivered += 1;
    if (this.retainBodies) this.outbox.push(mail);
    return { messageId: `rec_${randomUUID()}` };
  }

  clear(): void {
    this.outbox.length = 0;
    this.delivered = 0;
  }
}
