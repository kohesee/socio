-- ============================================================================
-- 16 · Record which stream bus actually ran
--
-- The Live Streams page carried a paragraph explaining that the specification
-- names Apache Kafka, that this used a Postgres queue implementing the same
-- contract, and that "a Kafka driver satisfying the same StreamBus interface is
-- a drop-in replacement if throughput ever warrants a broker".
--
-- By the time anyone read that, the Kafka driver existed, the compose stack ran
-- a broker, and the pipeline had been publishing to parsed.content with a
-- consumer group and a dead-letter topic for some time. The paragraph was
-- describing a decision that had already been reversed, and it was describing
-- it to the user, on screen, as a current fact about their system.
--
-- Correcting the sentence would fix it until the next time the two drift. The
-- page should not be asserting this at all: which bus ran is a fact the
-- pipeline knows every time a stage executes, so it records it here and the
-- page reports what happened.
-- ============================================================================

alter table public.stream_processing_log
  add column driver text check (driver in ('kafka', 'postgres'));

comment on column public.stream_processing_log.driver is
  'Which StreamBus implementation executed this stage. Written by the worker so the UI can report the live driver instead of describing one.';

create index stream_log_driver_idx
  on public.stream_processing_log (started_at desc)
  where driver is not null;

-- Surfaced through the console view the page already reads.
--
-- Reproduced verbatim from migration 12 with `driver` appended at the end:
-- CREATE OR REPLACE VIEW may only add columns, and only after the existing
-- ones, so inserting it where it reads best is taken as renaming a column.
create or replace view public.v_live_stream as
select
  l.stream_id,
  l.stage,
  l.status,
  l.records_processed,
  l.records_failed,
  l.processing_time,
  l.message,
  l.started_at,
  l.finished_at,
  d.source_name,
  d.source_type,
  l.driver
from public.stream_processing_log l
left join public.data_source_master d on d.source_id = l.source_id
order by l.started_at desc;

comment on view public.v_live_stream is
  'Reverse-chronological pipeline activity feed, including which stream bus ran each stage.';
