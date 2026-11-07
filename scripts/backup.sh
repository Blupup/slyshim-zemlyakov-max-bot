#!/bin/sh
set -eu
mkdir -p /backups
while true; do
  filename="/backups/citizens-$(date -u +%Y%m%d-%H%M%S).dump"
  if pg_dump -Fc -f "$filename"; then
    echo "Backup stored: $filename"
    find /backups -name 'citizens-*.dump' -type f -mtime +29 -delete
  else
    rm -f "$filename"
    echo "Backup failed" >&2
  fi
  sleep 86400
done
