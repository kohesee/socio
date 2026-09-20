#!/bin/sh
# Apply migrations in order, then seed. Runs once per `compose up`.
#
# `supabase db reset` is the CLI's job and the CLI is not in this image, so the
# migrations are applied directly. They are written to be applied in filename
# order and that is what happens here.
set -e

export PGHOST=db PGUSER=postgres PGDATABASE=postgres

echo "waiting for the auth schema..."
# GoTrue's healthcheck reports it is serving before its own migrations have
# necessarily landed. A migration here attaches a trigger to auth.users, so it
# waits for the table rather than the service.
i=0
until psql -tAc "select to_regclass('auth.users') is not null" | grep -q t; do
  i=$((i + 1))
  if [ "$i" -gt 60 ]; then
    echo "auth.users never appeared; is GoTrue healthy?" >&2
    exit 1
  fi
  sleep 2
done

# Idempotent: a second `compose up` against an existing volume must not try to
# recreate everything and fail.
# In its own schema, not public.
#
# The RLS guard migration fails the build if any public table lacks row-level
# security, and it caught this one immediately — correctly. A migration ledger
# is infrastructure, it is not application data, and putting it in public would
# also expose it through PostgREST, which reads that schema and no other.
psql -v ON_ERROR_STOP=1 -q -c "
  create schema if not exists _migrations;
  create table if not exists _migrations.applied (
    filename text primary key,
    applied_at timestamptz not null default now()
  );"

for file in /migrations/*.sql; do
  name=$(basename "$file")
  applied=$(psql -tAc "select 1 from _migrations.applied where filename = '$name'")
  if [ "$applied" = "1" ]; then
    echo "  skip   $name"
    continue
  fi
  echo "  apply  $name"
  psql -v ON_ERROR_STOP=1 -q -f "$file"
  psql -v ON_ERROR_STOP=1 -q -c "insert into _migrations.applied (filename) values ('$name')"
done

seeded=$(psql -tAc "select 1 from _migrations.applied where filename = '__seed__'")
if [ "$seeded" != "1" ]; then
  echo "  seed   seed.sql"
  psql -v ON_ERROR_STOP=1 -q -f /seed.sql
  psql -v ON_ERROR_STOP=1 -q -c "insert into _migrations.applied (filename) values ('__seed__')"
else
  echo "  skip   seed.sql"
fi

# Tell PostgREST to re-read the schema.
#
# It caches the schema at startup and it starts before this runs, so without
# this it serves an empty catalogue: every table request falls through to the
# OpenAPI spec, which is a 200 with a JSON body and therefore looks like success
# to a client. The symptom is "configs is not iterable" several layers away.
psql -v ON_ERROR_STOP=1 -q -c "notify pgrst, 'reload schema'"

echo "schema ready"
