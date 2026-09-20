# Architecture

How the project specification maps onto this implementation, and where it
deliberately diverges.

---

## 1 · Specification layers → implementation

The specification names nine layers. Six are implemented as named. Three are
implemented differently, and those are the substantive decisions in this project.

| Spec layer | Spec technology | Implemented as | Same? |
| --- | --- | --- | --- |
| Data Collection | APIs, Kafka | Bright Data Scraper API + Web Unlocker | yes |
| Streaming | Apache Kafka | Kafka **and** a Postgres queue, behind one `StreamBus` interface | yes |
| NLP Processing | Transformers | Rule-based lexicon + statistical methods | **differs** |
| Topic Intelligence | Dynamic Topic Modelling | **Python** — scikit-learn NMF with a NumPy temporal prior, over sliding windows on shared vocabulary | yes |
| Sentiment | NLP models | VADER-style rule scorer | **differs** |
| Semantic | Embeddings | PPMI–SVD with Procrustes alignment | yes |
| Knowledge Graph | Neo4j | Postgres + recursive CTE | **differs** |
| Visualization | D3.js | `d3-force` + hand-authored inline SVG | mostly |
| Analytics | Python analytics | TypeScript | **differs** |

Each divergence is argued below. None was made to save effort; in two cases the
implemented approach was more work than the named one would have been.

---

## 2 · Kafka, and a Postgres alternative

**What the spec asks for.** Apache Kafka as the streaming substrate between
collection and analysis.

**What is implemented.** Both, behind one interface. `src/lib/pipeline/bus.ts`
defines `StreamBus`: publish, consume-with-exclusive-claim, ack, nack, depth.

- `KafkaStreamBus` (`kafka-bus.ts`) runs against a real broker via kafkajs.
- `PostgresStreamBus` implements the same contract against the
  `ingestion_queue` table using `FOR UPDATE SKIP LOCKED`, a visibility lease,
  exponential-backoff retry and a dead-letter state.
- `InMemoryStreamBus` implements it again for tests.

Selection is the `KAFKA_BROKERS` environment variable. No pipeline stage knows
which driver it has.

### Mapping a queue contract onto a log

Kafka is not a queue, and the driver does not pretend otherwise. It is a
partitioned append-only log with per-consumer-group offsets, and every
difference below follows from that:

- **Offsets commit across a gap-free prefix only.** If messages 5, 6 and 8 are
  acked but 7 is not, the commit stops at 7 and both 7 and 8 replay. Committing
  past an unacked message would lose it. Downstream writes are idempotent
  (`content_hash`) precisely because this is at-least-once.
- **A nack republishes to a retry topic** with an incremented attempt header,
  then acks the original so the partition can advance. In-place retry would let
  one poison message block everything behind it in its partition. Past the
  attempt budget the message goes to a dead-letter topic.
- **Depth is consumer lag**, read from the admin API, plus the dead-letter
  topic's own lag as the failure count.
- **Topics are provisioned explicitly** — main, `.retry`, `.dlq` — because a
  consumer subscribing to a topic nobody has published to yet fails outright.

`npm run test:kafka` exercises all of this against a live broker, including the
dead-letter path.

### Which driver to use

Postgres lets a document be written to the corpus and enqueued for analysis in
**one transaction**, which no external broker can offer. With Kafka those are
two systems and two failure modes: a document written but never enqueued
disappears from the analysis silently. That is why the Postgres driver exists
and remains the default for single-worker deployments.

Kafka buys what a database queue cannot: independent consumer groups, replay
from an arbitrary offset, retention decoupled from processing, and horizontal
scale across partitions. Necessary as soon as more than one system needs to read
the same stream.

One caveat worth keeping in view: Kafka's design centre is millions of events per
second, and this platform ingests thousands of documents a day. Running a broker
here is a deliberate choice to match the specification and to keep the scaling
path open, not a throughput necessity — which is precisely why the Postgres
driver was kept rather than deleted.

---

## 3 · Transformers → statistical methods

**What the spec asks for.** Transformer models for language understanding and
sentiment.

**What is implemented.** A VADER-style rule scorer for sentiment
(`nlp/sentiment.ts`); PPMI–SVD embeddings for semantic similarity
(`nlp/embeddings.ts`); TF-IDF and NMF for topics; gazetteer-and-pattern entity
extraction (`nlp/entities.ts`).

**Why.**

*Explainability is a requirement here, not a preference.* The specification's
ethical controls demand context preservation and human validation. A researcher
has to be able to contest a number by pointing at what produced it. Every
sentiment score here decomposes into the words that produced it. Every drift
score decomposes into two lists of collocates. A fine-tuned transformer gives a
number and an attention map, and a viva panel cannot interrogate an attention map.

*Out-of-distribution risk.* A sentiment classifier trained on product reviews
reads political speech badly, and reads it badly in a direction nobody can
characterise. The failure is invisible: it returns confident scores that are
systematically wrong in an unknown way. A lexicon scorer has obvious, bounded,
documented failure modes — it cannot detect sarcasm, and it scores the affective
colouring of the wording rather than the speaker's stance.

*Determinism.* Given a seed, this pipeline produces byte-identical output on the
same corpus. A drift score that changes between runs would be indistinguishable
from a drift score that changed because the language did.

*Reproducibility.* No model downloads, no GPU, no version drift in a hosted
inference API. A marker can clone the repository in three years and get the same
numbers.

**What is given up.** Contextual disambiguation — these methods cannot tell the
two senses of "bank" apart within a single window. Nuance in sentiment. Recall on
entity extraction. Multilingual coverage beyond what the tokeniser handles.

**Where a transformer would genuinely help.** Sentence-level embeddings would
improve topic coherence on very short documents, and a fine-tuned NER model would
raise entity recall substantially. `nlp/embeddings.ts` is written against an
interface that a sentence-transformer backend could satisfy;
`embedding_store.vector_data` is a pgvector column and `model_name` is stored
per vector precisely so two embedding models can coexist during a migration.

---

## 4 · Neo4j → Postgres

**What the spec asks for.** Neo4j for the cultural knowledge graph.

**What is implemented.** `cultural_knowledge_node` and `knowledge_relationship`
tables, with `knowledge_graph_neighbourhood()` — a recursive CTE doing
bidirectional breadth-limited expansion with cycle detection.

**Why.** The graph is thousands of nodes, not millions, and every query it serves
is one or two hops: "what is connected to this concept", "which concepts sit
between the registers". Neither needs a graph engine. Keeping it in Postgres buys
real foreign keys from graph nodes to the corpus that produced them, one backup,
one connection pool, and no synchronisation problem between two stores.

**What is given up.** Deep traversal performance, and Cypher — which is a genuinely
better language for expressing path queries than a recursive CTE.

---

## 5 · Python → TypeScript

The specification names Python, Pandas and PyTorch. This is TypeScript end to
end.

**Why.** A single language across the collector, the pipeline, the API and the
dashboard means one dependency tree, one type system spanning the database schema
and the React props, and one build. A Python worker plus a TypeScript dashboard
would need a serialisation boundary and a second deployment target for a project
whose analytical hot path is a few hundred lines of matrix arithmetic.

The linear algebra that would have come from NumPy is in `nlp/linalg.ts`:
randomised truncated SVD, Jacobi symmetric eigendecomposition, modified
Gram-Schmidt, orthogonal Procrustes. About 300 lines, and readable — which for a
project whose examiners will ask *how* semantic drift is computed is worth more
than importing it.

---

## 6 · Database

All 20 specification tables exist under their specified names, with the
specified fields. Thirteen migrations, one per module group.

| Spec module | Tables | Migration |
| --- | --- | --- |
| A · Data source management | 1–2 | `..._data_sources.sql` |
| B · Digital content | 3–4 | `..._digital_content.sql` |
| C · State rhetoric | 5–6 | `..._state_rhetoric.sql` |
| D · Grassroots lexicon | 7–8 | `..._grassroots_lexicon.sql` |
| E · NLP processing | 9–10 | `..._nlp_processing.sql` |
| F · Topic modelling | 11–12 | `..._topic_modeling.sql` |
| G · Semantic shift | 13–14 | `..._semantic_shift.sql` |
| H · Knowledge graph | 15–16 | `..._knowledge_graph.sql` |
| I · Streaming analytics | 17–18 | `..._streaming.sql` |
| J · Research & analytics | 19–20 | `..._research.sql` |

### Additions beyond the specification

Each of these exists because the spec's own requirements cannot be met without it.

| Addition | Why |
| --- | --- |
| `ingestion_queue` | The Kafka substitute |
| `research_hypothesis`, `hypothesis_run` | Feature F08 needs somewhere to record what was tested and what came back |
| `research_audit_log` | "Provenance tracking" is not achievable without a trail |
| Enums replacing `VARCHAR` | The spec's `Source_Type: VARCHAR` would let `Government`, `government` and `Govt` coexist and fracture every aggregate |
| `content_hash` | Collection is at-least-once; without an idempotency key, re-scraping inflates every frequency count |
| `sample_size` on analytics | A metric without its denominator cannot be honestly displayed |
| Window columns on `semantic_shift_analysis` | "Drifted by 0.6" is uninterpretable without "between when and when" |
| `state_evidence` / `grassroots_evidence` on graph edges | Which register an edge came from is itself a finding |
| `processed_at` on the corpus | Doubles as the NLP work queue |

### Deliberate design decisions

**`topic_name` is not unique.** Topic identity is carried by matching topic-term
distributions across windows, not by the label. The label moves as the topic
moves; two distinct topics can share one. A unique constraint would conflate the
first case and reject the second.

**`NULLS NOT DISTINCT` on two constraints.** `grassroot_lexicon_master (term,
language, region)` and the analytics uniqueness key both include columns that are
legitimately null. Under the default null semantics, `ON CONFLICT` never fires
and every pipeline run re-inserts the whole table. This was a real bug, caught by
finding fifteen copies of the same lexicon row.

**Policy helpers are `SECURITY DEFINER`.** `is_researcher()`,
`current_researcher_id()`, `current_researcher_institution()`. The last one is
not an optimisation: the `researcher_master` SELECT policy needs the caller's
institution, and reading `researcher_master` inside that policy makes it invoke
itself. Postgres detects the loop and *every* query against the table fails. This
was also a real bug, and it manifested as the entire dashboard silently falling
back to client-side rendering.

---

## 7 · Register attribution

The single most consequential judgement in the system, so it is stated in one
place and enforced in one place.

**A document's register is determined by its source, never by its content.**

`collect.ts` assigns `author_type` from `source_type`: government → `state`,
news → `press`, social and forums → `grassroots`. Nothing reads the text.

Classifying by content — deciding that text which *sounds* official *is* official
— would beg the entire research question. The platform exists to measure the
distance between two registers; inferring which register a document belongs to
from its language would build the answer into the measurement.

Documents that cannot be structurally attributed are `unknown` and are excluded
from register comparisons rather than guessed at.

`press` is a third register and is kept out of the state/grassroots comparison
entirely: journalism quotes both sides, so counting it as either would
contaminate both distributions.

---

## 8 · Rendering

Server Components by default, with four client components:

| Component | Why it is a client component |
| --- | --- |
| `LiveConsole` | Supabase Realtime subscription |
| `KnowledgeGraph` | `d3-force` simulation |
| `DriftTable` | Validation actions with optimistic state |
| `AlertList`, `HypothesisPanel` | Action buttons with pending state |

Charts are hand-authored inline SVG rather than a charting library. Every chart
here is bespoke to one question — a register-split topic river, a narrative-gap
scatter against a parity diagonal — and none is a stock chart type. Inline SVG
also means they render on the server with the data already in them, and inherit
the theme through CSS custom properties without a JavaScript theme listener.

The mockup's "Microsoft" wordmark is **not** reproduced. This platform publishes
findings about political language; badging it with an unrelated company's brand
would misrepresent who stands behind those findings. The visual language of the
mockup — light neutral field, white cards, hairline borders, single strong
accent, dense tabular type — is kept.

---

## 9 · Windowing and topic fitting

Two decisions made after the first version was reviewed. Both changed what the
platform reports.

### Sliding rather than tumbling windows

Windows are a 7-day span advancing every 2 days, so a ten-week corpus produces
~35 observations instead of 10.

Resolution is the reason. A tumbling weekly window can only say "this changed
sometime in week 8"; a 2-day step locates it to within two days, which for a
platform measuring how fast public language reacts to events is the difference
between a measurement and a shrug. Each window still holds a full 7 days of
text, so the topic model and the embedding spaces have the same sample size to
work with — shrinking the window to gain resolution would instead trade away the
thing every method here depends on.

One place sliding windows must *not* be used naively: semantic drift compares
two windows a full span apart, never a step apart. Two windows two days apart
share five of their seven days, so their embedding spaces are built from nearly
the same text and every drift score would be crushed toward zero — the method
would be measuring the overlap rather than the language. Disjoint windows per
measurement; an overlapping series of measurements.

The cost: consecutive observations share most of their documents and are
strongly autocorrelated. A smooth trend in a sliding series is partly the
overlap talking, and the hypothesis engine's p-values are correspondingly
optimistic. This is stated in the UI wherever those numbers appear.

### Topics fitted on shared vocabulary

The topic model is fitted only on terms appearing in at least three documents
from **each** register.

Without that restriction NMF finds the register split before it finds any
subject. Official and public writing differ in nearly every word that is not a
subject noun, and those phrasings are the highest-weight features in the matrix.
Measured on this corpus, unrestricted topics came out as "sanctioned outlay ·
utilised" holding 134 official documents and zero public ones. Every topic was a
register, `register_balance` was ±1 by construction, and the whole
state-versus-grassroots comparison had nothing to compare.

Restricting the vocabulary removes the register signal from the factorisation
and leaves the subject signal. The excluded vocabulary is not discarded — it is
exactly what the align stage reports, per topic, as each register's
characteristic way of describing that subject.

**Topics are found on what the two sides share; the comparison is made on what
they do not.**
