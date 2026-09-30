# Live Digital Ethnography

**AI-assisted tracking of state rhetoric against grassroots lexicons**

A streaming platform that collects public political discourse, models how its
topics and vocabulary change over time, and measures the distance between how
institutions speak and how the public does.

It answers three questions continuously:

1. **What is being discussed?** — dynamic topic modelling over weekly windows,
   with topics tracked across windows so a theme has a history rather than a
   snapshot.
2. **Which words are changing meaning?** — diachronic word embeddings with
   Procrustes alignment, detecting terms whose surrounding vocabulary has shifted.
3. **How far apart are the two registers?** — per-term divergence between
   official communication and public discourse, including terms observed
   crossing from one into the other.

---

## Running it

```bash
docker compose up
```

That is the whole thing: Postgres, the Supabase API surface, Kafka, the Python
AI service, the web application and the pipeline worker. It applies the
migrations, seeds the corpus and runs the backfill. The dashboard is at
<http://localhost:3000>.

| | |
|---|---|
| Web application | <http://localhost:3000> |
| Supabase API | <http://localhost:54331> |
| Postgres | `postgres://postgres:postgres@localhost:54332/postgres` |
| Kafka | `localhost:29092` |

### The GPU

The AI service uses CUDA. On Windows this needs nothing installed beyond the
NVIDIA driver — Docker Desktop's WSL2 backend injects `/dev/dxg` and the
driver libraries into the container, so there is no PCI passthrough and no
`nvidia-container-toolkit` to set up. On **native Linux** that toolkit *is*
required, or the device reservation fails the service.

Without an NVIDIA GPU:

```bash
docker compose -f docker-compose.yml -f docker-compose.cpu.yml up
```

Expect the backfill to take roughly three times as long. Measured on this
corpus: **130s on an RTX 4060 against 376s on CPU.** Only transformer inference
is affected; nothing else in the pipeline changes.

## The AI pipeline runs in Python

The modelling layer is Python, as the specification asks: scikit-learn for
TF-IDF and NMF, NumPy for the temporal prior that makes the topic model
dynamic, and PyTorch for the part-of-speech tagging behind concept extraction.
It runs as a FastAPI service so the models load once rather than per window.

The web application and the pipeline orchestration stay TypeScript.

```bash
# Running the pieces directly, without Docker
pip install -r pipeline/requirements.txt -r pipeline/requirements-service.txt
uvicorn pipeline.service:app --port 8000

python pipeline/tests/test_dtm.py   # 8 checks, including agreement with sklearn
npm test                            # 16 checks on the TypeScript side
```

`AI_SERVICE_URL` points the worker at the service; it defaults to
`http://localhost:8000`.

## Quick start

```bash
npm install
```

```bash
npm run db:start
```

```bash
npm run setup:user
```

Fetch eight weeks of real discourse (about 20 minutes, no key needed):

```bash
npm run corpus:real
```

Replay it through the pipeline:

```bash
PIPELINE_CORPUS_DIR=data/corpus-real npm run worker -- --bootstrap
```

```bash
npm run dev
```

Then open <http://localhost:3000> and sign in with the credentials
`setup:user` printed.

### Where the data comes from

The platform observes **real sources by default**, and none of them needs a key:

| Register | Source | How |
| --- | --- | --- |
| State | **PIB** — the Government of India's press releases, English | RSS for live polling; release pages by PRID for backfill. Each release names its ministry. |
| Grassroots | **Reddit** — r/india, r/IndiaSpeaks, r/indianews and seven metro subreddits | The [Arctic Shift](https://arctic-shift.photon-reddit.com) archive, which can be queried by date. Self posts plus comments on each day's busiest threads; link posts are excluded because their text is a copied headline. |
| Press | The Hindu national RSS | Live only; kept out of register comparisons |

Without `PIPELINE_CORPUS_DIR` the worker collects live, backfilling
`PIPELINE_BACKFILL_DAYS` on first run. A snapshot exists so analysis can be
rerun on identical text. It is gitignored: Reddit content belongs to its
authors, and is rebuilt from the public archive rather than redistributed.

Non-English documents (about 5% of Reddit: Hinglish, Devanagari, Bengali) are
stored verbatim and **not analysed** — the sentiment lexicon, stopwords and POS
tagger are English, and on romanised Hindi they produce confident nonsense
rather than an error.

The synthetic corpus with planted findings is still there as a regression
fixture: `npm run sources -- synthetic`, then `npm run worker -- --bootstrap`.

---

## What is in the box

| Layer | Implementation |
| --- | --- |
| Collection | PIB + Reddit (Arctic Shift) + RSS, keyless; Bright Data optional; snapshot replay |
| Streaming | **Apache Kafka**, or a Postgres queue — one interface, pick by env var |
| NLP | Tokenisation, TF-IDF, rule-based sentiment, gazetteer entity extraction |
| Topics | NMF over **sliding windows**, fitted on shared vocabulary, matched across windows |
| Semantic shift | PPMI co-occurrence → truncated SVD → orthogonal Procrustes → local neighbourhood measure |
| Register comparison | Per-topic log-odds between official and public vocabulary |
| Knowledge graph | Postgres with a recursive-CTE traversal function |
| Storage | Supabase Postgres, all 20 tables from the specification, pgvector, RLS |
| Dashboard | Next.js 16 App Router, server components, inline-SVG charts |

Everything runs in TypeScript with no ML runtime, no model downloads and no GPU.
The reasoning behind that is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Dashboard at <http://localhost:3000> |
| `npm run build` | Production build |
| `npm run db:start` / `db:stop` | Local Supabase stack |
| `npm run db:reset` | Recreate the database from migrations + seed |
| `npm run db:types` | Regenerate `database.types.ts` from the live schema |
| `npm run setup:user` | Create a researcher account and link it |
| `npm run worker` | Run the pipeline continuously |
| `npm run worker -- --once` | One tick |
| `npm run worker -- --bootstrap` | Drain the backlog, then replay every window |
| `npm run worker -- --only collect,nlp` | Run selected stages |
| `npm run kafka:up` / `kafka:down` | Local Kafka broker + web UI on :8080 |
| `npm run test:kafka` | Integration-test the Kafka driver (publish, ack, retry, DLQ) |
| `npm run corpus` | Regenerate the simulation corpus |
| `npm run corpus:real` | Fetch real PIB + Reddit text into `data/corpus-real/` (`--days N`) |
| `npm run sources -- real\|synthetic` | Choose which sources are active |
| `npm run probe` | Run topics, drift and lexicon over a snapshot without the database |
| `npm run diagnose -- gateway` | Full drift ranking + a term's neighbours per window |
| `npm run smoke` | Sign in and assert every route renders |
| `npm run typecheck` | `tsc --noEmit` |

---

## The pipeline

Seven stages, run in order each tick:

```
collect → nlp → topics → lexicon → drift → align → metrics
```

Windows are **sliding**: a 7-day span advancing every 2 days, so a 10-week
corpus produces ~35 observations rather than 10. The trade-off is that
consecutive windows share most of their documents and are therefore
autocorrelated — noted wherever it matters.

- **collect** — walks source configurations that are due, pulls records through
  Bright Data (or the bundled corpus), normalises them and writes to the corpus.
  Deduplicated on a content hash, so collection is idempotent.
- **nlp** — per document: sentiment, TF-IDF keywords, entities, graph edges.
  This is the only stage that is per-document; the rest need a whole window.
- **topics** — refits NMF over a weekly window and matches the result against
  stored topic-term distributions, so a persisting topic keeps its row and
  accumulates a timeline. Topics with no documents for three windows retire.
- **lexicon** — finds vocabulary distinctively used by one register via
  log-odds-with-prior, and records the date a public coinage first appears in
  official communication.
- **drift** — embeds two consecutive windows, aligns them, and reports terms
  whose neighbours changed. The most expensive stage and the most guarded.
- **align** — per topic, the vocabulary each register uses more than the other.
  This is the comparison that reads across a row: both columns describe the
  same subject.
- **metrics** — daily narrative gap, per-register sentiment and lexical
  diversity, topic emergence rate; recomputes graph centrality.

A stage that throws is logged and the tick continues. Every stage writes a row
to `stream_processing_log`, which is what the Live Streams console displays.

### Bootstrapping

`--bootstrap` exists because the steady-state pipeline processes one batch per
tick, and a freshly seeded corpus of a few thousand documents would need dozens
of ticks before the analysis stages had enough data to run. Bootstrap drains
collect → nlp to completion, then replays the windowed stages **chronologically**.

That ordering is load-bearing, not an optimisation. Grassroots→state adoption is
only observable if a term is on record as public vocabulary *before* it turns up
in official text; processing only the latest window would see both registers
using it at once and correctly conclude that nothing crossed.

---

## Verifying it works

### On real text

`npm run probe` runs the modelling code over the snapshot without the
database, and prints what the dashboard would show next to the measurements
that say whether to believe it. The first run on real data is why most of the
analytical layer was changed; these are the before/after numbers for the week
of 16 September 2026 (r/india, r/IndiaSpeaks and r/indianews: 1,258 public
documents; 198 PIB releases. Drift rows use the full snapshot, cities included):

| Stage | Before (tuned on synthetic text) | After |
| --- | --- | --- |
| Drift | 717 of 817 nouns flagged. Top: `exercise`, `history`, `paper` | Noise-controlled: `reservation` (legislative seats → caste, merit), `seats` (reserved → elections), `amazon` (couriers → Swiggy, Zomato) |
| Topics | One topic held 168 of 198 official documents (`shri, minister, 2026, september`); the rest were public-only | Every topic has both registers: education, language policy, tax, defence, AI and data |
| Lexicon | 776 "emerging" terms led by `can't, right, good, life, parents` | 41, led by `upi` (74 documents vs 12 in the prior three weeks), `mdr`, `merchants`, `npci`, `charges` — the UPI merchant-charge dispute |
| Adoption | 144 terms "adopted by the state": `able, another, around` | 0 — none met the rule, which is the honest answer for that week |

`pipeline/tests/test_real_data_guards.py` pins each of these failures with a
small constructed input, so they cannot quietly return.

### On the synthetic fixture

The simulation corpus has three phenomena planted at known positions. A correct
pipeline recovers all three:

| Planted | Where | Recovered as |
| --- | --- | --- |
| `gateway` shifts from road infrastructure to digital identity | final complete window | rank-1 drift detection, ~0.9 |
| `queue fatigue` coined publicly in week 3, adopted officially in week 8 | weeks 3 → 8 | lexicon entry with `adopted_by_state_on` ~35 days later |
| Water-supply discussion triples | week 7 | `topic_explosion` alert |

`npm run diagnose -- gateway` prints the full drift ranking plus the term's
nearest neighbours in each window, which should show the sense flip directly:

```
baseline neighbours:  checkpoint, freight, bypass, corridor, toll
current neighbours:   portal, tokens, layer, login, database
```

---

## Running on Kafka

The stream bus has two drivers behind one interface. Postgres is the default;
set `KAFKA_BROKERS` and the pipeline uses Kafka instead, with no code change.

```bash
npm run kafka:up
```

```bash
KAFKA_BROKERS=localhost:9092 npm run worker -- --bootstrap
```

Topics (`parsed.content`, plus `.retry` and `.dlq` companions) are provisioned
automatically. Consumer lag and the dead-letter queue are visible at
<http://localhost:8080>.

The driver maps a queue contract onto a log honestly rather than pretending
Kafka is a queue: offsets are committed only across a gap-free prefix of acked
messages, and a failed message is republished to a retry topic with an
incremented attempt header so a poison message cannot block its partition. Past
the attempt budget it goes to the dead-letter topic. `npm run test:kafka`
exercises all of that against a real broker.

**Which to use.** Postgres lets a document be written to the corpus and enqueued
in one transaction, which no external broker can offer, and is the better choice
for a single worker. Kafka buys independent consumer groups, replay from an
arbitrary offset, and horizontal scale across partitions.

---

## Going live with Bright Data

Simulation mode ends the moment `BRIGHTDATA_API_KEY` is set. See
[docs/BRIGHTDATA.md](docs/BRIGHTDATA.md) for dataset IDs, Web Unlocker zones and
what each source type costs. In short:

```bash
# .env.local
BRIGHTDATA_API_KEY=your_key_here
BRIGHTDATA_UNLOCKER_ZONE=your_zone_name
```

Then point the seeded sources at real endpoints — the bundled ones use the
reserved `.invalid` TLD precisely so they cannot accidentally resolve to
somebody's real site.

---

## Honest limitations

Worth reading before presenting any of this as a finding.

**"Emerging" means rising, not merely informal.** A term enters the lexicon when
its share of public documents rises significantly against the previous three
weeks (z ≥ 3, because thousands of terms are tested per window) and the public
uses it more than the state. Measured in documents, not tokens. The first three
weeks of any corpus only build the baseline and report nothing.

**Documents are very unequal in length.** A PIB release has a median of ~260
content words, a Reddit post ~13. Topic fitting weights each register's rows
equally; the lexicon counts documents; neither is fully immune to the gap.

**The simulated corpus still produces a high narrative gap**, around 0.85 where a
real corpus would be lower. Template-generated registers share less surface text
than real ones do. The metric is behaving correctly; the fixture is extreme.

**Topics are fitted on shared vocabulary, deliberately.** Without that
restriction NMF finds the register split before it finds any subject — measured
on this corpus, unrestricted topics came out as "sanctioned outlay · utilised"
holding 134 official documents and zero public ones. Restricting the
factorisation to words both registers use removes the register signal and leaves
the subject signal. The excluded vocabulary is not lost; it is exactly what the
align stage reports per topic.

**Word-level register alignment was built and rejected.** Pairing each official
term with its nearest public neighbour in a shared embedding space produced
"difficulties" ↔ "alone" and "programme" ↔ "notice" — best similarity 0.178
against a median of 0.054. The comparison now sits at topic level, where the
claim ("these describe the same subject") is one the data supports.

**Sentiment measures register, not feeling.** Official communication is written
to sound positive, so state text reliably scores higher than public text about
the identical event. The platform therefore reports the two series separately and
never subtracts one from the other. A "sentiment gap" number would present a
convention of bureaucratic prose as a fact about public mood.

**Every word drifts, a little, all the time.** Between two random halves of
the same real week, a typical noun's neighbourhood "drifts" 0.74 by the local
measure; between two different weeks, 0.79. A threshold on the raw score is
therefore a threshold on noise. Each detection is now measured against the
term's own noise floor — the same comparison between halves of one window, at
matched sample size — and flagged only if every cross-period comparison beats
every same-period one by a margin (`PIPELINE_DRIFT_MIN_EXCESS`, default 0.2).
Drift is measured on grassroots text by default; pooled with PIB, a word's
neighbourhood mostly moves with which ministries happened to publish that week.

**A drift score is not evidence that a word's meaning changed.** A term can score
highly because the *topic* it lives in moved — a word tied to one news event
looks like it drifted when the event ends. Distinguishing genuine semantic change
from topical churn requires reading the documents, which is exactly what the
validation control records. Nothing is marked validated until a human says so.

**Correlations from the hypothesis engine are weak evidence.** Both series in any
test are daily aggregates of the same corpus, so they are autocorrelated and not
independent measurements. Treat p-values as a screen for which hypotheses deserve
a proper look.

**Entity extraction is rule-based and will miss things.** It is tuned for the six
entity types the specification asks for, which no off-the-shelf NER model emits.
It extracts institutions and deliberately does not extract people.

---

## Ethical controls

The specification lists four. They are implemented as code, not policy:

- **Context preservation** — every derived claim links back to the verbatim
  document, with its source URL. Corpus search exists so any aggregate can be
  traced to the text it came from.
- **Human validation** — semantic shifts are provisional until a named
  researcher signs off, recorded in the audit log.
- **Provenance tracking** — every analytical row names the model version that
  produced it. Bumping a version creates a new registry row rather than mutating
  the old one.
- **No automated political judgement** — register is assigned *structurally*
  from the source, never inferred from what a text says. Knowledge-graph edges
  built from co-occurrence are labelled `related_to` and never `supports` or
  `opposes`.

Two further constraints the specification implies:

- **No person-level profiling.** `@`-handles are dropped at tokenisation and no
  PERSON entities are extracted. Institutions are tracked; the individuals
  staffing them are not.
- **Sample sizes travel with every aggregate.** No figure is displayed without
  the number of documents behind it.

---

## Security posture

- Every analytical route requires an authenticated researcher. `proxy.ts`
  redirects anonymous requests to `/login`.
- RLS is enabled on all 24 tables with 33 policies. Reads require a registered
  researcher; the only permitted writes are validating a shift, acknowledging an
  alert, and authoring or running a hypothesis.
- The ingestion queue has RLS enabled and **no policy**, so it is unreachable
  through the Data API.
- The service role key is used by exactly one thing — the pipeline worker.
  `lib/supabase/admin.ts` throws if it is ever constructed in browser code.
- Policy helper functions are `SECURITY DEFINER` with a pinned `search_path`.

---

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — how the specification maps onto
  the implementation, and where it deliberately diverges
- [docs/SETUP.md](docs/SETUP.md) — local setup, hosted Supabase, deployment
- [docs/BRIGHTDATA.md](docs/BRIGHTDATA.md) — collecting from live sources
- [docs/METHODS.md](docs/METHODS.md) — the algorithms, with references

---

## Project layout

```
supabase/migrations/   13 migrations: the 20 spec tables, views, functions, RLS
supabase/seed.sql      sources, research team, hypotheses
src/lib/nlp/           tokeniser, TF-IDF, sentiment, linear algebra, embeddings,
                       topic model, metrics, entity extraction
src/lib/pipeline/      stream bus, six stages, orchestration, model registry
src/lib/brightdata/    API client, dataset registry, source adapters, extraction
src/lib/supabase/      browser / server / service-role clients, types
src/app/               six analytical views + login + search
src/components/        shell, cards, charts
scripts/               worker, corpus generator, user setup, smoke test, drift diagnosis
data/corpus/           the bundled simulation corpus
```
