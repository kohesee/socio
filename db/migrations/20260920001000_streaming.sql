-- ============================================================================
-- 10 · Module I — Streaming Analytics
-- Spec tables 17–18: TBL_STREAM_PROCESSING_LOG, TBL_REAL_TIME_ALERT
--
-- The spec names Apache Kafka as the streaming substrate. The queue below is a
-- Postgres-backed implementation of the same contract (at-least-once delivery,
-- claim-with-lease, retry with backoff, dead-lettering). src/lib/pipeline/bus.ts
-- defines the StreamBus interface both this and a real Kafka driver satisfy, so
-- swapping in Kafka at scale is a driver change rather than a rewrite. At this
-- project's throughput a broker would be infrastructure without a payoff.
-- ============================================================================

-- Spec table 17 · TBL_STREAM_PROCESSING_LOG
create table public.stream_processing_log (
  stream_id         uuid primary key default gen_random_uuid(),
  source_id         uuid references public.data_source_master (source_id) on delete set null,
  stage             text not null,       -- 'collect' | 'parse' | 'nlp' | 'topics' | 'drift' | 'graph' | 'metrics'
  records_processed integer not null default 0 check (records_processed >= 0),
  records_failed    integer not null default 0 check (records_failed >= 0),
  processing_time   double precision not null default 0 check (processing_time >= 0),  -- seconds
  status            public.stream_status not null default 'queued',
  message           text,

  started_at        timestamptz not null default now(),
  finished_at       timestamptz
);

comment on table public.stream_processing_log is
  'Spec table 17 · One row per pipeline stage execution. This is the audit trail behind the Live Streams console.';

create index stream_log_started_idx on public.stream_processing_log (started_at desc);
create index stream_log_stage_idx   on public.stream_processing_log (stage, started_at desc);
create index stream_log_status_idx  on public.stream_processing_log (status) where status in ('failed', 'running');

-- Spec table 18 · TBL_REAL_TIME_ALERT
create table public.real_time_alert (
  alert_id        uuid primary key default gen_random_uuid(),
  trigger_type    public.alert_trigger not null,
  title           text not null,
  description     text not null,
  severity        public.alert_severity not null default 'info',
  generated_date  timestamptz not null default now(),

  -- What the alert is about, so the UI can deep-link to the evidence.
  subject_term    text,
  topic_id        uuid references public.topic_master (topic_id) on delete set null,
  source_id       uuid references public.data_source_master (source_id) on delete set null,
  metric_value    double precision,

  acknowledged_by uuid,          -- FK added in the research migration
  acknowledged_at timestamptz
);

comment on table public.real_time_alert is
  'Spec table 18 · Detected events worth a human''s attention: sentiment swings, new terminology, topic explosions.';
comment on column public.real_time_alert.metric_value is
  'The number that tripped the threshold, kept so an analyst can judge whether the threshold was right.';

create index alert_generated_idx on public.real_time_alert (generated_date desc);
create index alert_severity_idx  on public.real_time_alert (severity, generated_date desc);
create index alert_open_idx      on public.real_time_alert (generated_date desc) where acknowledged_at is null;

-- ----------------------------------------------------------------------------
-- Ingestion queue — the Kafka-topic equivalent
-- ----------------------------------------------------------------------------
create table public.ingestion_queue (
  message_id    bigserial primary key,
  topic         text not null,                -- logical stream name, e.g. 'raw.reddit'
  payload       jsonb not null,
  source_id     uuid references public.data_source_master (source_id) on delete cascade,

  status        public.stream_status not null default 'queued',
  attempts      integer not null default 0 check (attempts >= 0),
  max_attempts  integer not null default 5 check (max_attempts > 0),
  last_error    text,

  -- Visibility timeout. A claimed message is invisible until locked_until passes,
  -- so a worker that dies mid-batch releases its work instead of stranding it.
  locked_until  timestamptz,
  available_at  timestamptz not null default now(),

  enqueued_at   timestamptz not null default now(),
  completed_at  timestamptz
);

comment on table public.ingestion_queue is
  'Postgres-backed work queue standing in for a Kafka topic. Claim-with-lease semantics; see dequeue_ingestion_batch.';
comment on column public.ingestion_queue.locked_until is
  'Lease expiry. Messages become visible again automatically when a worker dies without acking.';

create index ingestion_queue_ready_idx
  on public.ingestion_queue (topic, available_at)
  where status = 'queued';

create index ingestion_queue_stuck_idx
  on public.ingestion_queue (locked_until)
  where status = 'running';

-- Claim a batch atomically. SKIP LOCKED lets several workers drain the same
-- topic without ever handing the same message to two of them.
create or replace function public.dequeue_ingestion_batch(
  p_topic      text,
  p_batch_size integer default 32,
  p_lease_seconds integer default 300
)
returns setof public.ingestion_queue
language plpgsql
as $$
begin
  return query
  update public.ingestion_queue q
  set status = 'running',
      attempts = q.attempts + 1,
      locked_until = now() + make_interval(secs => p_lease_seconds)
  where q.message_id in (
    select inner_q.message_id
    from public.ingestion_queue inner_q
    where inner_q.topic = p_topic
      and inner_q.available_at <= now()
      and (
        inner_q.status = 'queued'
        -- Reclaim anything whose lease expired: the worker holding it is gone.
        or (inner_q.status = 'running' and inner_q.locked_until < now())
      )
    order by inner_q.enqueued_at
    limit p_batch_size
    for update skip locked
  )
  returning q.*;
end;
$$;

comment on function public.dequeue_ingestion_batch is
  'Atomically claims up to p_batch_size messages with a lease. Safe to call from multiple concurrent workers.';

-- Ack / nack. A nack either schedules a retry with exponential backoff or, once
-- the attempt budget is spent, parks the message as failed for inspection.
create or replace function public.complete_ingestion_message(
  p_message_id bigint,
  p_succeeded  boolean,
  p_error      text default null
)
returns void
language plpgsql
as $$
declare
  v_attempts integer;
  v_max      integer;
begin
  if p_succeeded then
    update public.ingestion_queue
    set status = 'succeeded', completed_at = now(), locked_until = null, last_error = null
    where message_id = p_message_id;
    return;
  end if;

  select attempts, max_attempts into v_attempts, v_max
  from public.ingestion_queue
  where message_id = p_message_id;

  if v_attempts is null then
    return;  -- message was purged while in flight; nothing to do
  end if;

  if v_attempts >= v_max then
    update public.ingestion_queue
    set status = 'failed', completed_at = now(), locked_until = null, last_error = p_error
    where message_id = p_message_id;
  else
    update public.ingestion_queue
    set status = 'queued',
        locked_until = null,
        last_error = p_error,
        -- Exponential backoff: 2s, 4s, 8s, 16s ...
        available_at = now() + make_interval(secs => power(2, v_attempts)::integer)
    where message_id = p_message_id;
  end if;
end;
$$;

comment on function public.complete_ingestion_message is
  'Acks a message, or nacks it into exponential-backoff retry until max_attempts is exhausted.';

-- ----------------------------------------------------------------------------
-- Realtime
--
-- The Live Streams console subscribes to inserts on the stage log, so a stage
-- completing appears immediately rather than on the next refresh. Only this one
-- table is published: pipeline activity is bursty (nothing for twenty seconds,
-- then six stages within one), which is the case polling handles worst.
--
-- Realtime respects RLS, so subscribers receive only rows their policies already
-- allow them to select. The alert table joins the publication for the same
-- reason — an alert a researcher needs to see should not wait for a page load.
--
-- The corpus and the queue are deliberately excluded. Streaming thousands of
-- document inserts to every connected browser would be a great deal of traffic
-- in service of a number that changes by one.
-- ----------------------------------------------------------------------------
--
-- Delivered with LISTEN/NOTIFY: a trigger announces each new row on a channel,
-- and the web application's live-console endpoint listens and forwards it to
-- the browser as a server-sent event. The payload is the row's key only; the
-- endpoint reads the row itself, as the requesting researcher, so RLS still
-- decides what each subscriber may see.

create or replace function public.notify_new_row()
returns trigger
language plpgsql
as $$
begin
  -- Parenthesised: ->> does not bind tighter than ||, and unbracketed this
  -- parsed as (text || json) ->> key, failing every insert into the table.
  perform pg_notify(tg_argv[0], tg_argv[1] || ':' || (row_to_json(new) ->> tg_argv[1]));
  return new;
end;
$$;

create trigger stream_processing_log_notify
  after insert on public.stream_processing_log
  for each row execute function public.notify_new_row('live_stream', 'stream_id');

create trigger real_time_alert_notify
  after insert on public.real_time_alert
  for each row execute function public.notify_new_row('live_alert', 'alert_id');
