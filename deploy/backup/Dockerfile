# Backup runner: PostgreSQL client + age. Nothing else.
FROM alpine:3.20

RUN apk add --no-cache postgresql16-client age coreutils tzdata bash \
 && adduser -D -u 10001 backup

COPY deploy/backup/backup.sh deploy/backup/restore.sh deploy/backup/restore-drill.sh \
     deploy/backup/backup-loop.sh /opt/backup/
RUN chmod 0555 /opt/backup/*.sh && chown -R root:root /opt/backup

USER backup
ENTRYPOINT ["/opt/backup/backup-loop.sh"]
