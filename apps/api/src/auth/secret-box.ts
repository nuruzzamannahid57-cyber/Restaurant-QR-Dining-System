import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Envelope encryption for the TOTP seed (D-09).
 *
 * AES-256-GCM with a random 96-bit IV per record, authenticated with a context
 * string so a ciphertext lifted from one column cannot be replayed into another.
 * Format: `v1.<iv>.<tag>.<ciphertext>` (base64url). The key lives in the
 * environment (a KMS-held key in production, per D-21), never in the database, so
 * a database dump alone does not let an attacker mint valid TOTP codes.
 */
/** 128-bit GCM tag — the length the envelope format records and verifies. */
const TAG_LENGTH = 16;

export class SecretBox {
  private static readonly VERSION = 'v1';
  private static readonly AAD = Buffer.from('qrdining:mfa-secret:v1', 'utf8');

  constructor(private readonly key: Buffer) {
    if (key.length !== 32) {
      throw new Error('SecretBox requires a 32-byte key');
    }
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    // GCM's tag length is pinned explicitly: without it an implementation may
    // accept a truncated tag, which is forgeable (Semgrep: gcm-no-tag-length).
    const cipher = createCipheriv('aes-256-gcm', this.key, iv, { authTagLength: TAG_LENGTH });
    cipher.setAAD(SecretBox.AAD);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [
      SecretBox.VERSION,
      iv.toString('base64url'),
      tag.toString('base64url'),
      ciphertext.toString('base64url'),
    ].join('.');
  }

  decrypt(payload: string): string {
    const parts = payload.split('.');
    if (parts.length !== 4 || parts[0] !== SecretBox.VERSION) {
      throw new Error('Unsupported secret envelope version');
    }
    const iv = Buffer.from(parts[1] as string, 'base64url');
    const tag = Buffer.from(parts[2] as string, 'base64url');
    const ciphertext = Buffer.from(parts[3] as string, 'base64url');
    if (iv.length !== 12 || tag.length !== 16) throw new Error('Malformed secret envelope');
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv, { authTagLength: TAG_LENGTH });
    decipher.setAAD(SecretBox.AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }
}

/** Constant-time string comparison for tokens, codes and CSRF values. */
export function constantTimeEquals(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
