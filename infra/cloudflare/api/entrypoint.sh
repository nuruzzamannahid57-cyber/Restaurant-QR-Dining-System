#!/bin/sh
# Starts the scanner, then the API — as `node`, never as root.
#
# The API's contract with the scanner is fail-closed: if clamd cannot be reached, menu
# uploads are refused rather than assumed clean (apps/api/src/uploads/clamav.scanner.ts).
# That is why this script never blocks the API on a fast clamd: a scanner that is still
# loading signatures must not take the ordering system down with it. It waits a bounded
# time for the socket, then hands over.
set -eu

CLAMD_CONF=/etc/clamav/clamd-cloudflare.conf
FRESHCLAM_CONF=/etc/clamav/freshclam-cloudflare.conf

mkdir -p /run/clamav
chown clamav:clamav /run/clamav /var/lib/clamav

# First boot has no signatures at all and clamd will not start without them, so that one
# download is blocking (one to three minutes, once per instance). Afterwards freshclam
# runs as a daemon and the API starts immediately.
if [ ! -f /var/lib/clamav/main.cvd ] && [ ! -f /var/lib/clamav/main.cld ]; then
  echo "clamav: no signature database on this instance yet, downloading" >&2
  freshclam --config-file="$FRESHCLAM_CONF" || \
    echo "clamav: first signature download failed; uploads will fail closed until it succeeds" >&2
else
  freshclam --daemon --checks=12 --config-file="$FRESHCLAM_CONF" >/dev/null 2>&1 || \
    echo "clamav: could not start the update daemon" >&2
fi

clamd --config-file="$CLAMD_CONF" &
CLAMD_PID=$!

i=0
while [ "$i" -lt 90 ]; do
  if [ -S /run/clamav/clamd.ctl ]; then
    break
  fi
  if ! kill -0 "$CLAMD_PID" 2>/dev/null; then
    echo "clamav: clamd exited during startup; uploads will fail closed" >&2
    break
  fi
  i=$((i + 1))
  sleep 1
done

# The image's own healthcheck and SIGTERM handling are the API's: exec replaces this
# shell so Node receives SIGTERM directly and its shutdown handler runs.
exec gosu node node dist/main.js
