#!/usr/bin/env bash
# ClamAV egress allowlist (host firewall).
#
# Docker gives a container "internet or nothing". The signature mirrors are the only
# hosts freshclam needs, so they are allowed explicitly and everything else from the
# ClamAV subnet is dropped — a compromised clamd cannot be used as a proxy.
#
#   sudo ./deploy/clamav/egress-allowlist.sh [subnet] [dns-server]
#   sudo ./deploy/clamav/egress-allowlist.sh --remove
#
# Idempotent: it removes its own rules before adding them again. Rules live in
# DOCKER-USER so Docker's own chains do not overwrite them.
set -euo pipefail

SUBNET="${1:-172.30.0.0/24}"
DNS="${2:-}"
MARK='qrdining-clamav'
UID_=$(id -u)
[ "$UID_" -eq 0 ] || { echo "run as root (sudo)" >&2; exit 1; }

# Docker creates DOCKER-USER when the daemon starts. On a host where the allowlist is
# installed before the first `docker compose up`, make it ourselves rather than failing
# with "No chain/target/match by that name".
if ! iptables -S DOCKER-USER >/dev/null 2>&1; then
  iptables -N DOCKER-USER
  iptables -A DOCKER-USER -j RETURN
fi

if ! command -v iptables >/dev/null; then
  echo "iptables not found: this script targets a Linux host with Docker" >&2
  exit 1
fi

flush() {
  # Delete our own rules by comment, oldest first, until none is left.
  while iptables -D DOCKER-USER -m comment --comment "${MARK}-out" -j RETURN 2>/dev/null; do :; done
  for host in "${MIRRORS[@]}"; do
    while iptables -D DOCKER-USER -s "$SUBNET" -d "$host" -p tcp --dport 443 \
      -m comment --comment "${MARK}-allow" -j RETURN 2>/dev/null; do :; done
  done
  while iptables -D DOCKER-USER -s "$SUBNET" -m comment --comment "${MARK}-drop" -j DROP 2>/dev/null; do :; done
}

# database.clamav.net is a CNAME set that rotates; resolve it and allow every
# address it currently points at. Re-run the script when the provider changes them
# (a weekly cron job is what docs/deployment.md recommends).
MIRRORS=()
if command -v getent >/dev/null; then
  mapfile -t MIRRORS < <(getent ahostsv4 database.clamav.net | awk '{print $1}' | sort -u)
fi
if [ "${1:-}" = "--remove" ]; then
  flush
  echo "removed the ClamAV egress rules"
  exit 0
fi
[ "${#MIRRORS[@]}" -gt 0 ] || { echo "could not resolve database.clamav.net" >&2; exit 1; }

flush
for host in "${MIRRORS[@]}"; do
  iptables -I DOCKER-USER 1 -s "$SUBNET" -d "$host" -p tcp --dport 443 \
    -m comment --comment "${MARK}-allow" -j RETURN
  echo "allow ${SUBNET} → ${host}:443 (signature mirror)"
done
if [ -n "$DNS" ]; then
  iptables -I DOCKER-USER 1 -s "$SUBNET" -d "$DNS" -p udp --dport 53 \
    -m comment --comment "${MARK}-allow" -j RETURN
  iptables -I DOCKER-USER 1 -s "$SUBNET" -d "$DNS" -p tcp --dport 53 \
    -m comment --comment "${MARK}-allow" -j RETURN
  echo "allow ${SUBNET} → ${DNS}:53 (DNS)"
fi
iptables -A DOCKER-USER -s "$SUBNET" -m comment --comment "${MARK}-drop" -j DROP
echo "drop everything else from ${SUBNET}"
echo "make this persistent: iptables-save > /etc/iptables/rules.v4 (netfilter-persistent)"
