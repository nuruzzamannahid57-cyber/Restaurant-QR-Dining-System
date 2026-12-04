import { SecretBox, constantTimeEquals } from './secret-box';

const KEY = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8');

describe('SecretBox (AES-256-GCM, D-09)', () => {
  it('round-trips a TOTP seed', () => {
    const box = new SecretBox(KEY);
    const secret = 'JBSWY3DPEHPK3PXP';
    const encrypted = box.encrypt(secret);
    expect(encrypted).not.toContain(secret);
    expect(encrypted.startsWith('v1.')).toBe(true);
    expect(box.decrypt(encrypted)).toBe(secret);
  });

  it('uses a fresh IV per encryption', () => {
    const box = new SecretBox(KEY);
    expect(box.encrypt('same')).not.toBe(box.encrypt('same'));
  });

  it('fails authentication when the ciphertext is altered', () => {
    const box = new SecretBox(KEY);
    const encrypted = box.encrypt('JBSWY3DPEHPK3PXP');
    const parts = encrypted.split('.');
    const tampered = [
      parts[0],
      parts[1],
      parts[2],
      Buffer.from('other-secret').toString('base64url'),
    ].join('.');
    expect(() => box.decrypt(tampered)).toThrow();
  });

  it('fails with the wrong key', () => {
    const encrypted = new SecretBox(KEY).encrypt('JBSWY3DPEHPK3PXP');
    const other = new SecretBox(Buffer.from('ffffffffffffffffffffffffffffffff', 'utf8'));
    expect(() => other.decrypt(encrypted)).toThrow();
  });

  it('refuses a truncated authentication tag', () => {
    // The tag length is pinned at 16 bytes on both the cipher and the decipher: a
    // short tag is forgeable in a way a full-length one is not (Semgrep rule
    // javascript.node-crypto.security.gcm-no-tag-length).
    const box = new SecretBox(KEY);
    const parts = box.encrypt('JBSWY3DPEHPK3PXP').split('.');
    const truncated = [
      parts[0],
      parts[1],
      Buffer.from('short-tag').toString('base64url'),
      parts[3],
    ].join('.');
    expect(() => box.decrypt(truncated)).toThrow(/Malformed secret envelope/);
  });

  it('rejects a key of the wrong length', () => {
    expect(() => new SecretBox(Buffer.alloc(16))).toThrow();
  });

  it('compares tokens in constant time', () => {
    expect(constantTimeEquals('abc', 'abc')).toBe(true);
    expect(constantTimeEquals('abc', 'abd')).toBe(false);
    expect(constantTimeEquals('abc', 'abcd')).toBe(false);
  });
});
