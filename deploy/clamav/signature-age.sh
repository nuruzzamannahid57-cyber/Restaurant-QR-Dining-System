#!/usr/bin/env bash
# Signature age as a Prometheus metric.
#
#   /usr/local/bin/signature-age.sh /var/lib/docker/volumes/qrdining_clamav-data/_data \
#                                  /var/lib/node_exporter/textfile/qrdining_clamav.prom
#
# The named volume is mounted on the host, so this runs as a host cron entry (every
# 15 minutes) and needs no access to the container. node_exporter's textfile collector
# then exposes:
#
#   qrdining_clamav_signature_age_seconds
#   qrdining_clamav_signatures_present
#
# Alert `ClamavSignaturesStale` fires above 48 h (see deploy/observability/alerts.yml).
set -euo pipefail

DATA_DIR="${1:-/var/lib/docker/volumes/qrdining_clamav-data/_data}"
OUT="${2:-/var/lib/node_exporter/textfile/qrdining_clamav.prom}"

# The three databases freshclam maintains. `daily` is the one that matters for
# detection; `main` and `bytecode` ship less often and are reported together.
newest=0
present=0
for db in main daily bytecode; do
  file="$(ls -1 "${DATA_DIR}/${db}".c[vl]d 2>/dev/null | head -n1 || true)"
  [ -n "$file" ] || continue
  present=$((present + 1))
  mtime="$(stat -c %Y "$file")"
  [ "$mtime" -gt "$newest" ] && newest="$mtime"
done

age=-1
[ "$newest" -gt 0 ] && age=$(($(date +%s) - newest))

umask 022
mkdir -p "$(dirname "$OUT")"
tmp="$(mktemp "${OUT}.XXXXXX")"
{
  echo "# HELP qrdining_clamav_signature_age_seconds Age of the newest signature database"
  echo "# TYPE qrdining_clamav_signature_age_seconds gauge"
  echo "qrdining_clamav_signature_age_seconds ${age}"
  echo "# HELP qrdining_clamav_signatures_present Number of signature databases found (expect 3)"
  echo "# TYPE qrdining_clamav_signatures_present gauge"
  echo "qrdining_clamav_signatures_present ${present}"
} > "$tmp"
mv "$tmp" "$OUT"
echo "signature age ${age}s, ${present} databases, written to ${OUT}"
