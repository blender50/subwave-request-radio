#!/bin/sh
# Started as root with PUID set (an Unraid template, a plain `docker run -e PUID=99 -e PGID=100`):
# give the data folder to that user and run as them. Started as a user already (Compose's
# `user: PUID:PGID`), or as root with no PUID: run as is.
set -e
if [ "$(id -u)" = "0" ] && [ -n "${PUID:-}" ]; then
  PGID="${PGID:-$PUID}"
  DATA="${DATA_DIR:-/data}"
  mkdir -p "$DATA"
  # Fix ownership only when it's wrong: a recursive chown on every start would be slow on big logs.
  if [ "$(stat -c '%u:%g' "$DATA")" != "$PUID:$PGID" ]; then
    echo "entrypoint: giving $DATA to $PUID:$PGID"
    chown -R "$PUID:$PGID" "$DATA"
  fi
  exec su-exec "$PUID:$PGID" "$@"
fi
exec "$@"
