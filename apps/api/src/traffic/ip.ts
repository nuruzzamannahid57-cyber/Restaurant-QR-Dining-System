/**
 * Minimal, allocation-light IP maths for traffic classification.
 *
 * We need exactly three things: normalise an address (including the
 * `::ffff:10.0.0.1` form Node returns on dual-stack sockets), decide whether it
 * falls inside a CIDR block, and know whether a peer is a trusted proxy. No
 * lookup tables, no dependencies.
 */

export interface ParsedIp {
  readonly version: 4 | 6;
  readonly bytes: Buffer;
}

export interface ParsedCidr extends ParsedIp {
  readonly prefix: number;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function parseIpv4(value: string): Buffer | null {
  const match = IPV4.exec(value);
  if (!match) return null;
  const parts = match.slice(1, 5).map((octet) => Number(octet));
  if (parts.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null;
  return Buffer.from(parts);
}

function parseIpv6(value: string): Buffer | null {
  if (!value.includes(':')) return null;
  const doubleColon = value.indexOf('::');
  if (doubleColon !== -1 && value.indexOf('::', doubleColon + 1) !== -1) return null;

  const expand = (part: string): string[] => (part.length === 0 ? [] : part.split(':'));
  const head = doubleColon === -1 ? expand(value) : expand(value.slice(0, doubleColon));
  const tail = doubleColon === -1 ? [] : expand(value.slice(doubleColon + 2));

  // A trailing dotted-quad (IPv4-mapped address) occupies two 16-bit groups.
  const groups: number[] = [];
  const all = [...head, ...tail];
  for (let index = 0; index < all.length; index += 1) {
    const group = all[index] as string;
    if (index === all.length - 1 && group.includes('.')) {
      const v4 = parseIpv4(group);
      if (!v4) return null;
      groups.push(v4.readUInt16BE(0), v4.readUInt16BE(2));
      continue;
    }
    if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
    groups.push(parseInt(group, 16));
  }

  const missing = 8 - groups.length;
  if (doubleColon === -1 ? missing !== 0 : missing < 0) return null;
  const filled =
    doubleColon === -1
      ? groups
      : [
          ...groups.slice(0, head.length),
          ...Array<number>(missing).fill(0),
          ...groups.slice(head.length),
        ];

  const bytes = Buffer.alloc(16);
  filled.forEach((group, index) => bytes.writeUInt16BE(group, index * 2));
  return bytes;
}

const IPV4_MAPPED_PREFIX = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff]);

/**
 * Canonicalise an address: trim, drop an IPv6 zone id, strip brackets, and map
 * IPv4-mapped IPv6 back to plain IPv4 so one guest cannot present as two
 * addresses by switching socket families.
 */
export function normaliseIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim();
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);
  const zone = value.indexOf('%');
  if (zone !== -1) value = value.slice(0, zone);
  const parsed = parseIp(value);
  if (!parsed) return null;
  if (parsed.version === 6 && parsed.bytes.subarray(0, 12).equals(IPV4_MAPPED_PREFIX)) {
    return Array.from(parsed.bytes.subarray(12)).join('.');
  }
  if (parsed.version === 4) return Array.from(parsed.bytes).join('.');
  return value.toLowerCase();
}

export function parseIp(raw: string | null | undefined): ParsedIp | null {
  if (!raw) return null;
  const value = raw.trim().replace(/^\[|\]$/g, '');
  const v4 = parseIpv4(value);
  if (v4) return { version: 4, bytes: v4 };
  const v6 = parseIpv6(value);
  if (v6) return { version: 6, bytes: v6 };
  return null;
}

export function parseCidr(raw: string): ParsedCidr | null {
  const trimmed = raw.trim();
  const slash = trimmed.lastIndexOf('/');
  if (slash === -1) {
    const ip = parseIp(trimmed);
    return ip ? { ...ip, prefix: ip.version === 4 ? 32 : 128 } : null;
  }
  const ip = parseIp(trimmed.slice(0, slash));
  if (!ip) return null;
  const prefix = Number(trimmed.slice(slash + 1));
  const maxPrefix = ip.version === 4 ? 32 : 128;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxPrefix) return null;
  return { ...ip, prefix };
}

export function ipInCidr(ip: ParsedIp, cidr: ParsedCidr): boolean {
  if (ip.version !== cidr.version) return false;
  const fullBytes = Math.floor(cidr.prefix / 8);
  const remainder = cidr.prefix % 8;
  for (let index = 0; index < fullBytes; index += 1) {
    if (ip.bytes[index] !== cidr.bytes[index]) return false;
  }
  if (remainder === 0) return true;
  const mask = 0xff << (8 - remainder);
  const left = ip.bytes[fullBytes] ?? 0;
  const right = cidr.bytes[fullBytes] ?? 0;
  return (left & mask) === (right & mask);
}

/** Compile a CIDR list once, then match cheaply on every request. */
export class CidrSet {
  private readonly ranges: ParsedCidr[];

  constructor(cidrs: readonly string[]) {
    this.ranges = cidrs
      .map((entry) => parseCidr(entry))
      .filter((entry): entry is ParsedCidr => entry !== null);
  }

  get size(): number {
    return this.ranges.length;
  }

  contains(rawIp: string | null | undefined): boolean {
    const ip = parseIp(normaliseIp(rawIp));
    if (!ip) return false;
    return this.ranges.some((range) => ipInCidr(ip, range));
  }
}

/**
 * Reject a venue range that would swallow the whole internet, and ranges that do
 * not parse. Called when an admin edits the setting and again before use.
 */
export function invalidVenueRanges(cidrs: readonly string[]): string[] {
  const problems: string[] = [];
  for (const entry of cidrs) {
    const parsed = parseCidr(entry);
    if (!parsed) {
      problems.push(`"${entry}" is not a valid CIDR block`);
      continue;
    }
    if (parsed.prefix === 0) {
      problems.push(`"${entry}" covers every address; list the venue's own subnets instead`);
      continue;
    }
    if (parsed.prefix < (parsed.version === 4 ? 8 : 16)) {
      problems.push(`"${entry}" is too broad to be a venue network (prefix too short)`);
    }
  }
  return problems;
}
