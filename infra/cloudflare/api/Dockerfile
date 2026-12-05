# The API container Cloudflare runs: the released image plus a local ClamAV.
#
# Why the scanner is in this image at all (docs/cloudflare-architecture.md, ADR CF-6):
# Cloudflare Containers cannot address each other over TCP, and the API's scanner client
# speaks the clamd INSTREAM protocol to a TCP endpoint. Rather than publish a scanner
# endpoint or weaken upload scanning, clamd runs beside the API on loopback — the address
# `CLAMAV_HOST=127.0.0.1` the API is already configured with, so no application code,
# contract or test changes.
#
# Build and push this instead of the plain runtime image when deploying to Cloudflare:
#   docker build -f infra/cloudflare/api/Dockerfile \
#     --build-arg API_IMAGE=ghcr.io/<owner>/<repo>-api@sha256:<digest> \
#     -t ghcr.io/<owner>/<repo>-api-cloudflare:<tag> .
#
# Everything the release job proved about the base image (scan, SBOM, signature) still
# applies to the layers below; the scanner layers are ours and are pinned by digest too.

ARG API_IMAGE=ghcr.io/OWNER/REPO-api:latest
FROM ${API_IMAGE}

# root only long enough to install the scanner and hand the process back to `node`.
USER root
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends clamav-daemon clamav-freshclam gosu \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /var/lib/clamav /run/clamav \
 && chown -R clamav:clamav /var/lib/clamav /run/clamav

COPY infra/cloudflare/api/clamd.conf /etc/clamav/clamd-cloudflare.conf
COPY infra/cloudflare/api/freshclam.conf /etc/clamav/freshclam-cloudflare.conf
COPY infra/cloudflare/api/entrypoint.sh /usr/local/bin/qrdining-entrypoint.sh
RUN chmod 0755 /usr/local/bin/qrdining-entrypoint.sh

ENV CLAMAV_HOST=127.0.0.1 \
    CLAMAV_PORT=3310

ENTRYPOINT ["/usr/local/bin/qrdining-entrypoint.sh"]
