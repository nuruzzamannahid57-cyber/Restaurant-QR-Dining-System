import { scrubString, scrubValue, isSensitiveKey } from './scrubber';

describe('log scrubber (B13 / A09)', () => {
  it('redacts bearer tokens and JWTs', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.c2lnbmF0dXJlLWhlcmU';
    expect(scrubString(`Authorization: Bearer ${jwt}`)).not.toContain(jwt);
    expect(scrubString(`token ${jwt}`)).not.toContain(jwt);
  });

  it('redacts cookie values but keeps the cookie name', () => {
    const scrubbed = scrubString('cookie: __Host-qrrefresh=abc123def456; qrcsrf=zzz');
    expect(scrubbed).not.toContain('abc123def456');
    expect(scrubbed).toContain('__Host-qrrefresh=');
  });

  it('redacts password/token style assignments', () => {
    expect(scrubString('password=hunter2hunter2')).not.toContain('hunter2hunter2');
    expect(scrubString('{"password":"s3cret-value"}')).not.toContain('s3cret-value');
    expect(scrubString('totp=123456')).not.toContain('123456');
  });

  it('keeps only the last four digits of a card-number-shaped string', () => {
    const scrubbed = scrubString('card 4111 1111 1111 1234 declined');
    expect(scrubbed).toContain('1234');
    expect(scrubbed).not.toContain('4111 1111');
    expect(scrubbed).not.toMatch(/\d{13,}/);
  });

  it('masks a PAN arriving inside a gateway webhook payload (B5)', () => {
    // A real SSLCommerz IPN carries card fields; none of them may reach a log line.
    const payload = {
      tran_id: 'qrd_abc_123',
      card_no: '4111 1111 1111 1111',
      note: 'paid with 5555-4444-3333-1111',
    };
    const scrubbed = JSON.stringify(scrubValue(payload));
    expect(scrubbed).toContain('1111');
    expect(scrubbed).not.toContain('4111 1111 1111');
    expect(scrubbed).not.toMatch(/\d{13,}/);
    expect(scrubbed).not.toContain('5555-4444');
  });

  it('masks email local parts and BD phone numbers', () => {
    expect(scrubString('login for rahim@example.com')).toBe('login for r***@example.com');
    expect(scrubString('call +8801712345678')).toContain('***5678');
  });

  it('scrubs objects recursively and by key name', () => {
    const scrubbed = scrubValue({
      email: 'a@b.test',
      password: 'plaintext-password',
      nested: { authorization: 'Bearer abcdefghijklmnop' },
      list: ['4111111111111111'],
    }) as Record<string, unknown>;
    expect(scrubbed.password).toBe('[redacted]');
    expect((scrubbed.nested as Record<string, unknown>).authorization).toBe('[redacted]');
    expect(JSON.stringify(scrubbed)).not.toContain('4111111111111111');
  });

  it('bounds depth and array size so a hostile payload cannot flood a log', () => {
    let deep: unknown = 'leaf';
    for (let index = 0; index < 20; index += 1) deep = { child: deep };
    expect(JSON.stringify(scrubValue(deep))).toContain('depth-limit');
    const wide = scrubValue(Array.from({ length: 500 }, (_, i) => i)) as unknown[];
    expect(wide).toHaveLength(50);
  });

  it('knows which keys are sensitive', () => {
    expect(isSensitiveKey('password')).toBe(true);
    expect(isSensitiveKey('MFAEncryptionKey')).toBe(true);
    expect(isSensitiveKey('name')).toBe(false);
  });

  it('handles circular structures', () => {
    const value: Record<string, unknown> = { name: 'x' };
    value.self = value;
    expect(JSON.stringify(scrubValue(value))).toContain('circular');
  });

  it('redacts SMTP credentials wherever they appear', () => {
    const password = 'a7f3c91e5b2d8046';
    expect(scrubString(`SMTP_PASSWORD=${password}`)).not.toContain(password);
    expect(scrubString(`smtpPassword: ${password}`)).not.toContain(password);

    const scrubbed = scrubValue({ smtpPassword: password, smtpHost: 'smtp.example.com' }) as Record<
      string,
      unknown
    >;
    expect(scrubbed.smtpPassword).not.toContain(password);
    expect(scrubbed.smtpHost).toBe('smtp.example.com');
  });
});
