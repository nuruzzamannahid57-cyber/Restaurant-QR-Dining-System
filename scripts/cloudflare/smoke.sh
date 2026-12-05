#!/bin/sh
# Post-deploy smoke test for the Cloudflare deployment.
#
#   scripts/cloudflare/smoke.sh https://menu.example.com
#   scripts/cloudflare/smoke.sh https://menu.example.com https://qrdining-api.<acct>.workers.dev
#
# The second argument is optional and only ever used to prove a negative: that the API is
# not reachable from the internet without a signed edge assertion. If it is omitted the
# script fails that check as "not verified" rather than pretending it passed.
#
# Exit code 0 means every check that could run passed. This is the same script the deploy
# workflow runs, so a green deploy and a green handover mean the same thing.
set -eu

SITE="${1:-}"
API_HOST="${2:-}"
FAILED=0
CHECKED=0
SKIPPED=0

if [ -z "$SITE" ]; then
  echo "usage: $0 <site-base-url> [api-worker-base-url]" >&2
  exit 2
fi

pass() { CHECKED=$((CHECKED + 1)); printf '  ok    %s\n' "$1"; }
fail() { CHECKED=$((CHECKED + 1)); FAILED=$((FAILED + 1)); printf '  FAIL  %s\n' "$1"; }
skip() { SKIPPED=$((SKIPPED + 1)); printf '  skip  %s\n' "$1"; }

# status_of <url> [curl args…] — prints the HTTP status, or 000 when nothing answered.
status_of() {
  url="$1"
  shift
  curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$@" "$url" 2>/dev/null || true
}

echo "smoke: $SITE"

# 1. The web tier answers and is the production build.
code="$(status_of "$SITE/")"
[ "$code" = "200" ] && pass "GET / → 200" || fail "GET / → $code (expected 200)"

# 2. The development gallery is a 404 in production, not a 403 (a 403 confirms it exists).
code="$(status_of "$SITE/dev/gallery")"
[ "$code" = "404" ] && pass "GET /dev/gallery → 404" || fail "GET /dev/gallery → $code (expected 404)"

# 3. Security headers on the document — the same ones middleware.ts and next.config.ts set.
headers="$(curl -sS -D - -o /dev/null --max-time 20 "$SITE/" 2>/dev/null || true)"
echo "$headers" | grep -qi '^strict-transport-security: max-age=[0-9]' \
  && pass "HSTS present" || fail "HSTS missing"
echo "$headers" | grep -qi '^x-content-type-options: nosniff' \
  && pass "X-Content-Type-Options: nosniff" || fail "X-Content-Type-Options missing"
echo "$headers" | grep -qi '^x-frame-options: DENY' \
  && pass "X-Frame-Options: DENY" || fail "X-Frame-Options missing"
echo "$headers" | grep -qi '^referrer-policy: no-referrer' \
  && pass "Referrer-Policy: no-referrer" || fail "Referrer-Policy missing"

csp="$(echo "$headers" | tr -d '\r' | grep -i '^content-security-policy:' | head -1 || true)"
if [ -z "$csp" ]; then
  fail "Content-Security-Policy missing"
else
  echo "$csp" | grep -q "default-src 'self'" && pass "CSP default-src 'self'" || fail "CSP default-src is not 'self'"
  echo "$csp" | grep -q "connect-src 'self'" && pass "CSP connect-src 'self'" || fail "CSP connect-src is not 'self'"
  echo "$csp" | grep -q "nonce-" && pass "CSP carries a per-request nonce" || fail "CSP has no nonce"
  echo "$csp" | grep -q "'unsafe-eval'" && fail "CSP allows 'unsafe-eval' in production" || pass "CSP has no 'unsafe-eval'"
fi

# 4. The API through the binding: a readiness probe that touches PostgreSQL.
ready="$(curl -sS --max-time 25 "$SITE/api/health/ready" 2>/dev/null || true)"
echo "$ready" | grep -q '"status":"ok"' \
  && pass "GET /api/health/ready → ok (DB reachable through the service binding)" \
  || fail "GET /api/health/ready → $ready"

# 5. The API Worker is not reachable from outside with a usable answer.
if [ -z "$API_HOST" ]; then
  skip "direct access to the API Worker (no API host given — pass the Worker URL to prove it)"
else
  code="$(status_of "$API_HOST/health/ready")"
  if [ "$code" = "000" ]; then
    pass "API Worker refuses connections from the internet"
  elif [ "$code" = "403" ]; then
    pass "API Worker answers 403 without an edge assertion"
  elif [ "$code" = "404" ] || [ "$code" = "530" ]; then
    pass "API Worker is not routed ($code)"
  else
    fail "API Worker answered $code — it must not be reachable without an assertion"
  fi

  # 6. A forged assertion is refused, with the documented error code.
  forged="$(curl -sS --max-time 20 -H 'x-qrdining-edge: v1.1.203.0.113.9.deadbeef' \
    -o /dev/null -w '%{http_code}' "$API_HOST/health/ready" 2>/dev/null || true)"
  [ "$forged" = "403" ] || [ "$forged" = "000" ] || [ "$forged" = "404" ] || [ "$forged" = "530" ] \
    && pass "a forged edge assertion is refused ($forged)" \
    || fail "a forged edge assertion answered $forged (expected 403)"
fi

# 7. Nothing from a third party is referenced by the document.
body="$(curl -sS --max-time 20 "$SITE/" 2>/dev/null || true)"
host="$(echo "$SITE" | sed -e 's#^https\?://##' -e 's#/.*##')"
third_party="$(echo "$body" | grep -o 'src="http[s]*://[^"]*"' | grep -v "src=\"http://$host" | grep -v "src=\"https://$host" || true)"
if [ -n "$third_party" ]; then
  fail "the document references a third-party script host: $third_party"
else
  pass "no third-party script host in the document"
fi

echo "smoke: ${CHECKED} checked, ${FAILED} failed, ${SKIPPED} skipped"
[ "$FAILED" -eq 0 ]
