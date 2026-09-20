# Setup

## Requirements

- Node.js 20 or later (developed on 24)
- Docker Desktop, running — the local Supabase stack needs it
- ~4 GB free disk for the Supabase container images on first run

---

## Local development

### 1 · Install

```bash
npm install
```

### 2 · Start Supabase

```bash
npm run db:start
```

First run pulls about a dozen container images and takes several minutes.
Afterwards it is a few seconds.

This applies all 13 migrations and runs `supabase/seed.sql`, which registers the
five sources, the research team and three hypotheses.

The command prints the local URLs and keys. `.env.local` in this repository
already contains them — they are the standard Supabase local demo keys, which
only work against `127.0.0.1`.

Useful endpoints:

| What | Where |
| --- | --- |
| API | <http://127.0.0.1:54321> |
| Studio (SQL editor, table browser) | <http://127.0.0.1:54323> |
| Postgres | `postgresql://postgres:postgres@127.0.0.1:54322/postgres` |
| Mail catcher | <http://127.0.0.1:54324> |

### 3 · Create your account

```bash
npm run setup:user
```

Creates the Supabase Auth user *and* links it to a `researcher_master` row. Both
are needed: the RLS policies key on the researcher row, so an auth user without
one can sign in and will correctly see nothing.

Locally it defaults to `researcher@vit.example` / `ethnography-local-dev` and
prints them. To choose your own:

```bash
npm run setup:user -- --email you@vit.ac.in --name "Your Name" --password "something-long"
```

Re-running it resets the password rather than failing, so it always converges on
a working login.

### 4 · Fill the corpus

```bash
npm run worker -- --bootstrap
```

Collects ~3,400 documents from the bundled simulation corpus, analyses all of
them, then replays every weekly window through the topic, lexicon and drift
stages. Takes about 25 seconds.

### 5 · Run the dashboard

```bash
npm run dev
```

<http://localhost:3000>

### 6 · Optional: run the pipeline continuously

In a second terminal:

```bash
npm run worker
```

Ticks every 20 seconds. The Live Streams console updates in real time through
Supabase Realtime.

---

## Verifying the install

```bash
npm run smoke
```

Signs in and asserts every route renders **server-side** with its expected
content. This catches the failure mode neither `tsc` nor `next build` can see: a
server component that compiles and then throws at request time.

```bash
npm run diagnose -- gateway
```

Prints the drift ranking and the planted sense flip. `gateway` should be rank 1
with its neighbours moving from road infrastructure to digital identity.

---

## Resetting

```bash
npm run db:reset
```

Drops and recreates the database from migrations and seed. **This deletes the
corpus and your account** — re-run `setup:user` and `worker -- --bootstrap`
afterwards.

Regenerate the simulation corpus (deterministic, but re-anchored to today's
date):

```bash
npm run corpus
```

---

## Running on Kafka (optional)

The pipeline uses a Postgres-backed queue by default. To run it on a real broker:

```bash
npm run kafka:up
```

Starts a single-node Kafka in KRaft mode on `localhost:9092`, plus a web UI on
<http://localhost:8080> for inspecting topics, consumer lag and the dead-letter
queue.

```bash
KAFKA_BROKERS=localhost:9092 npm run worker -- --bootstrap
```

The worker's opening line reports which driver it selected. Topics are created
automatically.

Verify the driver independently of the pipeline:

```bash
npm run test:kafka
```

This publishes to a throwaway topic and asserts the parts that are easy to get
silently wrong: offsets committing across a gap, a nacked message reappearing
with its attempt count incremented, and a twice-failed message reaching the
dead-letter topic instead of cycling forever.

```bash
npm run kafka:down
```

For a hosted broker, set `KAFKA_SSL=true` and the `KAFKA_SASL_*` variables.

---

## Hosted Supabase

### 1 · Link the project

```bash
npx supabase login
```

```bash
npx supabase link --project-ref your-project-ref
```

### 2 · Push the schema

```bash
npm run db:push
```

Applies all migrations to the hosted database. The seed is **not** applied
automatically — run `supabase/seed.sql` from the SQL editor if you want the
sample sources.

### 3 · Point the app at it

In `.env.local` (and in your deployment's environment):

```
NEXT_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
```

Both non-public keys are in Project Settings → API.

> The service role key bypasses every RLS policy. It belongs only in the worker's
> environment. Never put it in a client bundle, a repository, or anything
> prefixed `NEXT_PUBLIC_`.

### 4 · Create a researcher

```bash
npm run setup:user -- --email you@vit.ac.in --name "Your Name"
```

Against a hosted project this refuses the local default credentials and generates
a strong password, printed once.

### GitHub integration

If you have connected this repository through Supabase's GitHub integration:

- **Working directory**: `.` (the `supabase/` folder is at the repository root)
- Migrations in `supabase/migrations/` apply automatically on push to the linked
  branch.

Migrations are append-only once shared. To change the schema after pushing,
create a new migration rather than editing an existing one:

```bash
npx supabase migration new describe_the_change
```

---

## Deployment

The dashboard is a standard Next.js app and deploys anywhere Next 16 runs.

Environment variables needed:

| Variable | Needed by |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | app and worker |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | app |
| `SUPABASE_SERVICE_ROLE_KEY` | **worker only** |
| `BRIGHTDATA_API_KEY` | worker, if collecting live |
| `BRIGHTDATA_UNLOCKER_ZONE` | worker, if collecting live |

The worker is a long-running Node process, not a serverless function — a drift
run takes a couple of seconds and a bootstrap takes half a minute. Run it on a
small always-on instance, or as a scheduled container.

---

## Troubleshooting

**`npm run db:start` hangs or fails**
Docker Desktop is not running. Start it and retry. First run also pulls several
GB of images.

**Dashboard is empty after signing in**
Either the pipeline has not run (`npm run worker -- --bootstrap`) or your account
has no researcher row. The app distinguishes these: an unregistered account gets
an explicit "Account not registered" page rather than a blank dashboard.

**"infinite recursion detected in policy"**
An RLS policy is querying its own table. The fix pattern is a `SECURITY DEFINER`
helper function — see `current_researcher_institution()` in migration 13.

**Pages render blank but the HTML response is large**
A server component threw and Next fell back to client rendering. Check the dev
server's console; the error is logged there. `npm run smoke` detects this, because
it asserts against the server-rendered DOM rather than the whole response.

**Kafka: "This server does not host this topic-partition"**
The broker is up but the topic does not exist yet. The driver provisions topics
on first publish and first subscribe; if this persists, check the broker is
reachable at the address in `KAFKA_BROKERS`.

**Pipeline stages report "skipped"**
Usually correct behaviour, not a fault. Stages decline to compute on insufficient
data — a window under 40 documents, windows sharing too little vocabulary to
align, a window with only one register present. The skip message says which.

**Drift finds nothing**
Needs two consecutive complete windows, ≥ 40 documents each, ≥ 50 shared terms,
and terms occurring ≥ 10 times in both. Lower `PIPELINE_DRIFT_THRESHOLD` to see
weaker candidates, but read the evidence-strength grading before believing them.
