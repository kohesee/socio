-- ============================================================================
-- Retire the Postgres ingestion queue.
--
-- It was the alternative to Kafka behind the StreamBus interface. Kafka is now
-- the only bus, the Postgres driver has been removed, and nothing reads or
-- writes the table or calls its functions. Dropped rather than left behind, so
-- the schema does not document a path the code no longer has.
-- ============================================================================

drop function if exists public.dequeue_ingestion_batch cascade;
drop function if exists public.complete_ingestion_message cascade;
drop table if exists public.ingestion_queue cascade;
