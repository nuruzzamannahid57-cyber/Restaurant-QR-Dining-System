import type { MailSmtpConfig } from '../config/env.schema';
import {
  SmtpMailer,
  headerSafe,
  singleRecipient,
  tlsOptionsFor,
  transportOptionsFor,
} from './smtp.mailer';

const CONFIG: MailSmtpConfig = {
  host: 'smtp.bhojondine.com',
  port: 587,
  secure: false,
  user: 'bills@bhojondine.com',
  password: 'app-password-9f2c41',
  fromName: 'BhojonDine',
  fromAddress: 'bills@bhojondine.com',
  replyTo: null,
};

class CapturingTransport {
  readonly sent: Record<string, unknown>[] = [];
  failWith: Error | null = null;

  async sendMail(options: Record<string, unknown>): Promise<{ messageId: string }> {
    if (this.failWith) throw this.failWith;
    this.sent.push(options);
    return { messageId: 'captured-1' };
  }
}

describe('SMTP adapter (D-39)', () => {
  it('pins TLS 1.2 and certificate verification, on both transports', () => {
    expect(tlsOptionsFor(CONFIG)).toEqual({ minVersion: 'TLSv1.2', rejectUnauthorized: true });

    const starttls = transportOptionsFor({ ...CONFIG, secure: false });
    expect(starttls.requireTLS).toBe(true);
    expect(starttls.tls).toEqual({ minVersion: 'TLSv1.2', rejectUnauthorized: true });

    const implicit = transportOptionsFor({ ...CONFIG, port: 465, secure: true });
    // Nothing weakens the floor when implicit TLS is used either.
    expect(implicit.tls).toEqual({ minVersion: 'TLSv1.2', rejectUnauthorized: true });

    // There is no environment switch that turns verification off.
    expect(JSON.stringify({ starttls, implicit })).not.toMatch(/rejectUnauthorized":false/);
  });

  it('strips CR, LF and control characters from every header field', () => {
    expect(headerSafe('Bill\r\nBcc: attacker@example.com')).toBe('Bill Bcc: attacker@example.com');
    expect(headerSafe('a\nb')).toBe('a b');
    expect(headerSafe('tab\there')).toBe('tab here');
    expect(headerSafe('nul\u0000byte')).toBe('nul byte');
    expect(headerSafe('x'.repeat(500)).length).toBe(200);
  });

  it('refuses a recipient that is not exactly one bare address', () => {
    expect(() => singleRecipient('a@example.com, b@example.com')).toThrow(/single bare address/);
    expect(() => singleRecipient('"Name" <a@example.com>')).toThrow();
    expect(() => singleRecipient('a@example.com\r\nBcc: b@example.com')).toThrow();
    expect(singleRecipient(' Guest@Example.com ')).toBe('Guest@Example.com');
  });

  it('builds a message whose headers carry no newline, and no credentials', async () => {
    const transport = new CapturingTransport();
    const mailer = new SmtpMailer(CONFIG, transport);

    const sent = await mailer.send({
      to: 'guest@example.com',
      subject: 'Your bill\r\nBcc: attacker@example.com',
      text: 'Fixed template, no guest text.',
      attachments: [
        {
          filename: 'bill\r\n.pdf',
          content: Buffer.from('%PDF-1.4'),
          contentType: 'application/pdf',
        },
      ],
    });
    expect(sent.messageId).toBe('captured-1');

    const message = transport.sent[0] as Record<string, unknown>;
    expect(message.subject).not.toMatch(/[\r\n]/);
    expect(message.subject).toBe('Your bill Bcc: attacker@example.com');
    expect((message.from as { name: string }).name).not.toMatch(/[\r\n]/);
    expect(message.to).toBe('guest@example.com');
    // The password belongs to the transport, never to the message or its options.
    expect(JSON.stringify(message)).not.toContain(CONFIG.password);
    expect((message.attachments as { filename: string }[])[0]?.filename).not.toMatch(/[\r\n]/);
  });

  it('surfaces a transport failure without inventing a message id', async () => {
    const transport = new CapturingTransport();
    const error = new Error(`auth failed for ${CONFIG.user}:${CONFIG.password}`);
    error.name = 'SmtpAuthError';
    transport.failWith = error;

    const mailer = new SmtpMailer(CONFIG, transport);
    await expect(
      mailer.send({ to: 'guest@example.com', subject: 'x', text: 'y' }),
    ).rejects.toMatchObject({ name: 'SmtpAuthError' });
  });
});
