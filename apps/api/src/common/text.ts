/**
 * Control-character checks, as a scan rather than a regex.
 *
 * A regex like `/[\u0000-\u001f]/` is the obvious spelling, but it trips
 * `no-control-regex` — and the lint rule is right in spirit: control characters in
 * a value that reaches a log line, a mail header or a PDF content stream are how
 * log forging and header injection start. Keeping the scan in one place makes the
 * rule explicit instead of scattering escape hatches.
 */
export function hasControlCharacter(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function stripControlCharacters(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    out += code <= 0x1f || code === 0x7f ? ' ' : char;
  }
  return out;
}
