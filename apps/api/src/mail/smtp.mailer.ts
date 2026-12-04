import { Logger } from '@nestjs/common';
import { createTransport, type SendMailOptions, type Transporter } from 'nodemailer';
import { stripControlCharacters } from '../common/text';
import type { MailSmtpConfig } from '../config/env.schema';
import { MailerPort, OutgoingMail, SentMail } from './mailer.port';

/**
 * The real mail transport: the restaurant's own mailbox over SMTP (D-39).
 *
 * No third-party email service is in the path. That has three consequences the
 * code below takes seriously:
 *
 *  * **TLS is not negotiable.** TLS 1.2 is the floor, certificate verification is
 *    always on (`rejectUnauthorized: true`), and on 587 the connection is required
 *    to upgrade (`requireTLS`) rather than silently continuing in the clear if the
 *    server does not offer STARTTLS. There is no environment flag to loosen any of
 *    this — a flag like that is the thing an attacker asks for, and the thing an
 *    operator flips at 2am.
 *  * **Headers are data, not text.** Every header field is stripped of CR, LF and
 *    other control characters here as well as at the validation boundary: the
 *    adapter is the last place a newline could become a second header.
 *  * **Credentials are never logged.** The password is held in the transport, and
 *    errors are reduced to a class name before they reach a log line.
 */

/** The slice of nodemailer's transporter this adapter uses. Injected in tests. */
export interface MailTransport {
  sendMail(options: SendMailOptions): Promise<{ messageId?: string; accepted?: string[] }>;
  verify?(): Promise<boolean>;
  close?(): void;
}

/**
 * Strip everything a mail library might treat as a header boundary. Returns one
 * line, always — never throws, because a value that reaches here has already been
 * validated once and this is the belt to that braces.
 */
export function headerSafe(value: string, maxLength = 200): string {
  // Control characters become spaces rather than disappearing, so two header fields
  // cannot be glued into one word (`Bill\r\nBcc:` must not become `BillBcc:`).
  return stripControlCharacters(value).replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

/** One bare address, no display name, no list. Anything else is refused. */
export function singleRecipient(value: string): string {
  const safe = headerSafe(value, 254);
  if (safe.includes(',') || safe.includes(';') || safe.includes('"') || safe.includes('<')) {
    throw new Error('refusing a recipient header that is not a single bare address');
  }
  if (!/^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{2,63})+$/.test(safe)) {
    throw new Error('refusing a recipient that is not a bare email address');
  }
  return safe;
}

/**
 * The TLS contract, in one place so a test can assert it rather than reading the
 * transport's internals.
 */
export function tlsOptionsFor(config: MailSmtpConfig): {
  minVersion: 'TLSv1.2';
  rejectUnauthorized: true;
} {
  // `secure` only selects implicit TLS vs STARTTLS; the floor is the same either way.
  void config;
  return { minVersion: 'TLSv1.2', rejectUnauthorized: true };
}

export function transportOptionsFor(config: MailSmtpConfig): Record<string, unknown> {
  return {
    host: config.host,
    port: config.port,
    secure: config.secure,
    // 587 without STARTTLS is a downgrade to plaintext; refuse it instead.
    requireTLS: !config.secure,
    auth: { user: config.user, pass: config.password },
    tls: tlsOptionsFor(config),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    pool: false,
  };
}

export class SmtpMailer implements MailerPort {
  readonly provider = 'smtp';
  private readonly logger = new Logger(SmtpMailer.name);
  private readonly transport: MailTransport;

  constructor(
    private readonly config: MailSmtpConfig,
    transport?: MailTransport,
  ) {
    this.transport = transport ?? (createTransport(transportOptionsFor(config)) as Transporter);
  }

  async send(mail: OutgoingMail): Promise<SentMail> {
    const message = this.buildMessage(mail);
    try {
      const info = await this.transport.sendMail(message);
      return { messageId: info.messageId ?? `smtp_${Date.now().toString(36)}` };
    } catch (error) {
      // The transport's error can quote the server's banner; the class name is all
      // that is safe to keep, and all that is useful for a retry decision.
      this.logger.warn(`smtp delivery failed: ${error instanceof Error ? error.name : 'unknown'}`);
      throw error;
    }
  }

  /** Exposed so a test can assert exactly what headers would leave the building. */
  buildMessage(mail: OutgoingMail): SendMailOptions {
    const subject = headerSafe(mail.subject, 180);
    const fromName = headerSafe(this.config.fromName, 80);
    const to = singleRecipient(mail.to);
    if (subject.length === 0) throw new Error('refusing to send a message with no subject');

    return {
      from: { name: fromName, address: this.config.fromAddress },
      to,
      replyTo: this.config.replyTo ? singleRecipient(this.config.replyTo) : undefined,
      subject,
      // Only what we generated. `mail.text` is built by the caller from the fixed
      // template and bill data, never from free text a guest typed.
      text: mail.text,
      attachments: mail.attachments?.map((attachment) => ({
        filename: headerSafe(attachment.filename, 120),
        content: attachment.content,
        contentType: attachment.contentType,
      })),
      // The transport is asked not to add its own headers from the message body.
      headers: { 'X-Auto-Response-Suppress': 'All' },
      disableFileAccess: true,
      disableUrlAccess: true,
    };
  }
}
