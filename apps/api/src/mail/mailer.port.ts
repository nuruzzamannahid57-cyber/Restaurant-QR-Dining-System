export interface OutgoingMail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly attachments?: ReadonlyArray<{ filename: string; content: Buffer; contentType: string }>;
}

export interface SentMail {
  readonly messageId: string;
}

export const MAILER = Symbol('MAILER');

export interface MailerPort {
  send(mail: OutgoingMail): Promise<SentMail>;
}
