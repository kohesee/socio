# Setup

## Requirements

- Node.js 22+
- Python 3.11 with the packages in `pipeline/requirements*.txt`
- Docker Desktop, running — for PostgreSQL and Kafka
- An NVIDIA GPU is recommended for the AI service and the research study; both
  run on CPU, about three times slower

The simplest path is `docker compose up`, which runs everything (see the
README). The steps below run the web application, worker and AI service on the
host, with only the database and broker in Docker — the faster loop for
development.

### Docker, replaying a snapshot

By default the containerised worker collects live. To replay a snapshot from
`npm run corpus:real` instead (it is mounted at `/app/snapshot`):

```bash
PIPELINE_CORPUS_DIR=/app/snapshot docker compose up -d
```

In Git Bash on Windows, prefix it with `MSYS_NO_PATHCONV=1`. Otherwise Git
Bash rewrites `/app/snapshot` into a Windows path
(`C:/Program Files/Git/app/snapshot`), the worker finds no snapshot, and
collection silently reports 0 documents. PowerShell and cmd need no prefix.

The worker replays every window on its first start only. To replay again (after
changing a model, say), clear what the windowed stages derived and restart it:

```bash
npm run db:clear-analysis
```

```bash
docker compose restart worker
```

This keeps the corpus, the NLP results and the stored embeddings, so the
replay re-fits the windows without re-reading or re-embedding anything.

---

## Local development

### 1 · Install

```bash
npm install
```

```bash
pip install -r pipeline/requirements.txt -r pipeline/requirements-service.txt
```

### 2 · Start PostgreSQL and Kafka

```bash
npm run db:start
```

PostgreSQL 17 with pgvector on `localhost:54332`, Kafka (KRaft, single node) on
`localhost:29092`.

```bash
npm run db:reset
```

Builds the schema from `db/migrations/` and runs `db/seed.sql`, which registers
the real sources (PIB, Reddit, The Hindu) and pauses the synthetic ones. `.env.local`
needs only:

```
DATABASE_URL=postgres://postgres:postgres@localhost:54332/postgres
KAFKA_BROKERS=localhost:29092
```

### 3 · Create your account

```bash
npm run setup:user
```

Creates the account in `auth.users` *and* links it to a `researcher_master` row.
Both are needed: the RLS policies check the researcher row, so an account
without one can sign in and then sees nothing. Local defaults are printed; to
choose your own:

```bash
npm run setup:user -- --email you@vit.ac.in --name "Your Name" --password "something-long"
```

Re-running it resets the password rather than failing, so it always converges on
a working login. Researchers can also register themselves at `/register`.

### 4 · Start the AI service

```bash
uvicorn pipeline.service:app --port 8000
```

Loads the POS tagger and the document encoder (multilingual-e5-large) on start;
`/health` reports `modelsReady` once both are resident. The first start
downloads about 2.7GB of models into the Hugging Face cache.

### 5 · Fill the corpus

Fetch a real snapshot once (about 20 minutes, no key needed):

```bash
npm run corpus:real
```

and replay it through the pipeline:

```bash
PIPELINE_CORPUS_DIR=data/corpus-real npm run worker -- --bootstrap
```

Collection writes the documents and publishes them to Kafka; the NLP stage
drains the topic (and embeds each batch for the topic model); then every window is replayed through the topic, lexicon and
drift stages. About 30 minutes for eight weeks on a laptop GPU. Without
`PIPELINE_CORPUS_DIR` the worker collects live, backfilling
`PIPELINE_BACKFILL_DAYS` on first run.

### 6 · Run the dashboard

```bash
npm run dev
```

<http://localhost:3000>

### 7 · Optional: run the pipeline continuously

```bash
npm run worker
```

Ticks every 20 seconds. The Live Streams console updates as stages complete,
over server-sent events fed by Postgres LISTEN/NOTIFY.

---

## Verifying the install

```bash
npm run smoke
```

Signs in and asserts every route renders **server-side** with its expected
content, and that an account with no researcher row can read nothing. This
catches the failure mode neither `tsc` nor `next build` can see: a server
component that compiles and then throws at request time.

```bash
npm test
```

Runs every file in `pipeline/tests/`: the topic model on synthetic windows with
a planted register style, the drift noise controls, the guards added after the
first real-data run, and the simulation study behind the research method's
direction test (see docs/RESEARCH.md). Each file also runs on its own, e.g.
`python pipeline/tests/test_topics.py`.

---

## Resetting

```bash
npm run db:reset
```

Drops and rebuilds the schema **and deletes the pipeline's Kafka topics** — a
fresh database would otherwise be handed the previous corpus's messages. This
deletes the corpus and your account; re-run `setup:user` and the bootstrap
afterwards.

Switch between the real sources and the synthetic fixture (planted findings,
for regression checks):

```bash
npm run sources -- synthetic
```

---

## Kafka

Required, and started by `npm run db:start`. Verify the driver independently of
the pipeline:

```bash
npm run test:kafka
```

This publishes to a throwaway topic and asserts the parts that are easy to get
silently wrong: offsets committing across a gap, a nacked message reappearing
with its attempt count incremented, and a twice-failed message reaching the
dead-letter topic instead of cycling forever.

For a hosted broker, set `KAFKA_SSL=true` and the `KAFKA_SASL_*` variables.

---

## Gemini (optional)

The research study asks Gemma 4 31B to name usage types its keywords cannot
name confidently. Add to `.env.local`:

```
GEMINI_API_KEY=...
```

Calls are one per reported word, cached in `data/llm-cache.json`, and capped by
`LLM_MAX_CALLS_PER_RUN` (default 40). Without a key, keyword labels are kept and
marked as such.

---

## Deployment

The dashboard is a standard Next.js app and deploys anywhere Next 16 runs on
Node (it needs a TCP connection to Postgres, so not an edge runtime).

| Variable | Needed by |
| --- | --- |
| `DATABASE_URL` | app, worker, migration runner |
| `KAFKA_BROKERS` | worker |
| `AI_SERVICE_URL` | worker (default `http://localhost:8000`) |
| `GEMINI_API_KEY` | study, optional |
| `BRIGHTDATA_API_KEY`, `BRIGHTDATA_UNLOCKER_ZONE` | worker, only for Bright Data sources |

Run `npm run db:migrate` on deploy. The worker is a long-running Node process,
not a serverless function; run it on a small always-on instance, or as a
container (the compose `worker` service).

---

## Troubleshooting

**`npm run db:start` hangs or fails**
Docker Desktop is not running, or its engine is unhealthy (`docker version`
failing with HTTP 500 means restart Docker Desktop).

**"DATABASE_URL is not set"**
Add it to `.env.local` (step 2). Every process reads it at first query.

**Dashboard is empty after signing in**
Either the pipeline has not run or your account has no researcher row. An
unregistered account gets an explicit "Account not registered" page rather than
a blank dashboard.

**"infinite recursion detected in policy"**
An RLS policy is querying its own table. The fix pattern is a `SECURITY DEFINER`
helper function — see `current_researcher_institution()` in the RLS migration.

**Pages render blank but the HTML response is large**
A server component threw and Next fell back to client rendering. Check the dev
server's console. `npm run smoke` detects this, because it asserts against the
server-rendered DOM rather than the whole response.

**The bootstrap says "backlog drained in 0 batches" right after collecting**
Stale Kafka messages from a previous database. `npm run db:reset` deletes the
topics; if Kafka was down when you reset, delete them by hand or reset again.

**Pipeline stages report "skipped"**
Usually correct behaviour: stages decline to compute on insufficient data — a
window under 40 documents, a window with only one register present. The skip
message says which.
