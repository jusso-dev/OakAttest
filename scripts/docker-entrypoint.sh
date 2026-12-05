#!/bin/sh
set -eu

: "${DATABASE_URL:?DATABASE_URL is required}"

RUN_MIGRATIONS="${RUN_MIGRATIONS:-true}"
RUN_SEEDS="${RUN_SEEDS:-true}"
MIGRATION_ONLY="${MIGRATION_ONLY:-false}"

if [ "$RUN_MIGRATIONS" = "true" ] || [ "$MIGRATION_ONLY" = "true" ]; then
  : "${DATABASE_MIGRATION_URL:?DATABASE_MIGRATION_URL is required when RUN_MIGRATIONS=true}"
  : "${DATABASE_APP_PASSWORD:?DATABASE_APP_PASSWORD is required when RUN_MIGRATIONS=true}"

  # Coordinate concurrent multi-replica boots using a PostgreSQL advisory lock
  # held for the lifetime of the migration subshell.
  MIGRATION_LOCK_KEY=782462119
  psql "$DATABASE_MIGRATION_URL" -v ON_ERROR_STOP=1 -c "SELECT pg_advisory_lock(${MIGRATION_LOCK_KEY});" >/dev/null

  cleanup_lock() {
    psql "$DATABASE_MIGRATION_URL" -c "SELECT pg_advisory_unlock(${MIGRATION_LOCK_KEY});" >/dev/null 2>&1 || true
  }
  trap cleanup_lock EXIT INT TERM

  DATABASE_URL="$DATABASE_MIGRATION_URL" npm run db:migrate
  npm run db:postdeploy

  if [ "$RUN_SEEDS" = "true" ]; then
    DATABASE_URL="$DATABASE_MIGRATION_URL" npm run db:seed:plans
    DATABASE_URL="$DATABASE_MIGRATION_URL" npm run db:seed:frameworks
    DATABASE_URL="$DATABASE_MIGRATION_URL" npm run db:seed:admin
  fi

  cleanup_lock
  trap - EXIT INT TERM
fi

if [ "$MIGRATION_ONLY" = "true" ]; then
  echo "[entrypoint] MIGRATION_ONLY=true; database migrations complete."
  exit 0
fi

exec npm run start
