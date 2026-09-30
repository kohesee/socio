# Architecture

How the project specification maps onto this implementation, and where it
deliberately diverges.

---

## 1 · Specification layers → implementation

The specification names nine layers. Most are implemented as named; the ones
implemented differently are the substantive decisions in this project.

| Spec layer | Spec technology | Implemented as | Same? |
| --- | --- | --- | --- |
| Data Collection | APIs, Kafka | PIB, Reddit (Arctic Shift) and RSS, keyless; Bright Data optional | yes |
| Streaming | Apache Kafka | Apache Kafka (KRaft), with retry and dead-letter topics | yes |
| NLP Processing | Transformers | multilingual-e5-large document embeddings and a BERT POS tagger; rule-based sentiment and entities | partly |
| Topic Intelligence | Dynamic Topic Modelling | **Python** — k-means on multilingual-e5-large document embeddings with LEACE register erasure and a temporal centroid prior, over sliding windows | yes |
| Sentiment | NLP models | VADER-style rule scorer | **differs** |
| Semantic | Embeddings | PPMI–SVD with Procrustes alignment | yes |
| Knowledge Graph | Neo4j | Postgres + recursive CTE | **differs** |
| Visualization | D3.js | `d3-force` + hand-authored inline SVG | mostly |
| Analytics | Python analytics | Python for modelling and the research study; TypeScript for orchestration and the dashboard | mostly |

Each divergence is argued below. None was made to save effort; in two cases the
implemented approach was more work than the named one would have been.

---

## 2 · Kafka

**What the spec asks for.** Apache Kafka as the streaming substrate between
collection and analysis.

**What is implemented.** Kafka, and only Kafka. `src/lib/pipeline/bus.ts`
defines `StreamBus` — publish, consume-with-exclusive-claim, ack, nack, depth —
and `KafkaStreamBus` (`kafka-bus.ts`) implements it against a real broker via
kafkajs. `InMemoryStreamBus` implements it again for tests. An earlier version
also had a Postgres queue behind the same interface; it was removed when Kafka
became mandatory, and its table dropped.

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

### Two systems, and what that costs

A document is written to Postgres and then published to Kafka. Those are two
systems, and a crash between the two writes would leave a document stored and
never analysed. The NLP stage closes that gap: whenever the topic is empty it
sweeps for documents with no `processed_at` collected more than ten minutes ago
and analyses them, so a lost publish costs latency rather than data.
`npm run db:reset` deletes the pipeline's topics along with the schema;
otherwise a fresh database is handed the previous corpus's messages.

Kafka's design centre is millions of events per second, and this platform
ingests thousands of documents a day. Running a broker here matches the
specification and keeps the scaling path open — independent consumer groups,
replay from an offset, horizontal scale across partitions — rather than being a
throughput necessity.

---

## 3 · Transformers, where they earn their place

**What the spec asks for.** Transformer models for language understanding and
sentiment.

**What is implemented.** Transformers where a statistical method was measurably
failing, and statistical methods where they are the better instrument.

- **Topics** run on `intfloat/multilingual-e5-large` document embeddings
  (`pipeline/encoder.py`, `pipeline/topics.py`). The TF-IDF + NMF model they
  replaced found word co-occurrence, not subjects: it split one subject across
  its different wordings, found the register split before any subject, and on
  real Reddit-scale weeks was dominated by whatever the public repeated most.
  See [METHODS.md](METHODS.md) §4.
- **Concept extraction** tags parts of speech with a BERT tagger
  (`vblagoje/bert-english-uncased-finetuned-pos`).
- **The research study** ([RESEARCH.md](RESEARCH.md)) encodes every occurrence
  of a word in context with the same encoder, which is what makes it possible
  to ask whether two registers use a word the same way.
- **Sentiment** stays a VADER-style rule scorer (`nlp/sentiment.ts`), **drift**
  stays PPMI–SVD with Procrustes alignment, and **entities** stay
  gazetteer-and-pattern (`nlp/entities.ts`).
- **An LLM (Gemma 4 31B)** names usage types in the research study whose
  keywords are ambiguous, and nothing else. Calls are capped and cached, and an
  LLM label is stored with its source; no measurement depends on one.

**Why sentiment stays a lexicon.**

*Explainability.* The specification's ethical controls demand context
preservation and human validation. A researcher has to be able to contest a
number by pointing at what produced it. Every sentiment score here decomposes
into the words that produced it; a fine-tuned classifier gives a number and an
attention map.

*Out-of-distribution risk.* A sentiment classifier trained on product reviews
reads political speech badly, in a direction nobody can characterise. A lexicon
scorer has obvious, bounded, documented failure modes — it cannot detect
sarcasm, and it scores the affective colouring of the wording rather than the
speaker's stance.

**What using an encoder costs.** A 2.2GB model, a GPU for comfortable speed
(about three times slower on CPU), and determinism only given the same model
revision. The encoder is loaded from safetensors, which cannot execute code on
load; each document is embedded once and stored, so a replay does not re-encode.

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

## 5 · Python and TypeScript

The specification names Python, Pandas and PyTorch for the analytical layer.
The modelling is Python — the encoder, the topic model, semantic drift, phrase
extraction and the research study — served by a FastAPI process
(`pipeline/service.py`) that loads its models once rather than per window.

The collector, the pipeline orchestration, the database access and the
dashboard are TypeScript: one type system from the database rows to the React
props, and one process that owns every write to the corpus. The worker calls
the Python service over HTTP; the service reads and writes only the embedding
columns itself, so tens of megabytes of vectors per window never cross the
process boundary.

---

## 6 · Database

All 20 specification tables exist under their specified names, with the
specified fields, in plain PostgreSQL 17 with pgvector. Migrations are applied
by `scripts/db.ts` in filename order, one transaction each.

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
| `auth.users`, `auth.sessions` | Accounts and sessions live in the database; the row-level security policies read `auth.uid()` |
| `digital_content_master.embedding`, `topic_master.centroid` | The topic model's document vectors, embedded once, and each topic's centroid carried to the next window |
| `llm_judgement` | Cached LLM labels, so a rerun makes no calls |
| `research_hypothesis`, `hypothesis_run` | Feature F08 needs somewhere to record what was tested and what came back |
| `research_audit_log` | "Provenance tracking" is not achievable without a trail |
| Enums replacing `VARCHAR` | The spec's `Source_Type: VARCHAR` would let `Government`, `government` and `Govt` coexist and fracture every aggregate |
| `content_hash` | Collection is at-least-once; without an idempotency key, re-scraping inflates every frequency count |
| `sample_size` on analytics | A metric without its denominator cannot be honestly displayed |
| Window columns on `semantic_shift_analysis` | "Drifted by 0.6" is uninterpretable without "between when and when" |
| `state_evidence` / `grassroots_evidence` on graph edges | Which register an edge came from is itself a finding |
| `processed_at` on the corpus | Doubles as the NLP work queue |

### Deliberate design decisions

**`topic_name` is not unique.** Topic identity is carried by the model row a
topic owns across windows (`topic_master.model_row`), not by the label. The label moves as the topic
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
| `LiveConsole` | Server-sent events from `/api/live`, fed by Postgres `LISTEN/NOTIFY` |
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

### Topics fitted on register-erased embeddings

Embeddings encode style as well as subject, and a press release differs in
style from a Reddit post whatever it is about. Clustered as they are, documents
split by who wrote them before what they are about: every topic a register,
`register_balance` ±1 by construction, and the whole state-versus-grassroots
comparison with nothing to compare. The TF-IDF model had the same failure —
unrestricted, its topics came out as "sanctioned outlay · utilised" holding 134
official documents and zero public ones.

So register is erased from each window's embeddings with LEACE before topics
are fitted, and each register carries equal weight in the fit. The TF-IDF model
could only get the same effect by fitting on words both registers use, which
threw most of the vocabulary away; erasure removes the register direction and
keeps everything else. `pipeline/tests/test_topics.py` shows the same data
clustered without erasure putting the state in topics of its own.

The words each register uses for a subject are not lost: they are what the
align stage reports per topic.

**Topics are found on what the two sides share; the comparison is made on what
they do not.**
