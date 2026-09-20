# Collecting live data with Bright Data

The platform ships in simulation mode. This document covers switching it to real
collection.

Endpoints below were verified against <https://docs.brightdata.com> in September
2026. If something 404s, check `https://docs.brightdata.com/llms.txt`, which
indexes the current documentation.

---

## Which surface for which source

Bright Data offers several products. This platform uses two, and the choice is
made per source in `source_configuration.api_type`.

| Source type | Surface | Why |
| --- | --- | --- |
| Reddit, X, Instagram, TikTok, YouTube | **Web Scraper API** | Bright Data maintains a parser; returns clean structured JSON |
| Government portals, regional news | **Web Unlocker** | No dataset exists; returns raw HTML for our own extractor |
| Anything with a feed | **RSS / public API** | Plain HTTP, no Bright Data credit spent |

`src/lib/brightdata/client.ts` implements both. `src/lib/brightdata/extract.ts`
handles the HTML → text extraction that Web Unlocker responses need.

---

## 1 · Get a key

1. Sign up at <https://brightdata.com>.
2. Settings → API keys → create one.
3. For Web Unlocker, create a zone under Proxies & Scraping → Web Unlocker and
   note its **name**.

```bash
# .env.local
BRIGHTDATA_API_KEY=your_key_here
BRIGHTDATA_UNLOCKER_ZONE=your_zone_name
```

Simulation mode ends as soon as `BRIGHTDATA_API_KEY` is non-empty. The header
banner disappears and the collect stage starts making real requests.

---

## 2 · Dataset IDs

Web Scraper API datasets are identified by a `gd_...` string. They are
account-visible constants, not secrets, but they change as Bright Data revises
its scrapers — so all of them are overridable by environment variable.

```bash
# Documented public values, already the defaults
BRIGHTDATA_DATASET_REDDIT_POSTS=gd_lvz8ah06191smkebj4
BRIGHTDATA_DATASET_REDDIT_COMMENTS=gd_lvzdpsdlw09j6t702

# Not shipped with a default — find yours in the dashboard
BRIGHTDATA_DATASET_X_POSTS=
BRIGHTDATA_DATASET_NEWS=
```

The X and news IDs are deliberately blank rather than guessed. A wrong `gd_`
string produces a 400 at collection time with no indication why, which is a worse
failure than an explicit "not configured".

To find one: dashboard → Web Scraper API → pick the scraper → API request
builder. The `dataset_id` query parameter is the value.

Registry lives in `src/lib/brightdata/datasets.ts`.

---

## 3 · Point the sources at real endpoints

The seeded sources use the reserved `.invalid` TLD, which can never resolve —
deliberately, so that enabling a key cannot send traffic to whatever real site
happens to own a placeholder domain.

Update them through Studio (<http://127.0.0.1:54323>) or SQL:

```sql
update public.data_source_master
set endpoint = 'https://real-ministry-site.gov.example/press-releases'
where source_name = 'Ministry of Rural Development';

update public.source_configuration sc
set collect_urls = array['https://real-ministry-site.gov.example/press-releases'],
    api_type = 'web_unlocker',
    unlocker_zone = 'your_zone_name'
from public.data_source_master s
where s.source_id = sc.source_id
  and s.source_name = 'Ministry of Rural Development';
```

For a discovery-based social source:

```sql
update public.source_configuration sc
set api_type = 'scraper_api',
    dataset_id = 'gd_lvz8ah06191smkebj4',
    discover_keywords = array['water supply', 'road repair', 'digital portal'],
    collect_urls = '{}',
    limit_per_input = 50
from public.data_source_master s
where s.source_id = sc.source_id
  and s.source_name = 'Public Social Feed';
```

### Register attribution

`source_type` determines the register a source's documents are assigned:

| `source_type` | Register |
| --- | --- |
| `government` | `state` |
| `news_media` | `press` |
| `social_media`, `community_forum` | `grassroots` |

This is never inferred from content. If you add a ministry's X account, register
it as a **separate source** with `source_type = 'government'` — otherwise its
posts are counted as grassroots discourse and the central comparison is wrong.

---

## 4 · Test one source before enabling all of them

```bash
npm run worker -- --once --only collect
```

Watch the output. On failure the collect stage also writes a `source_failure`
alert, visible on the Live Streams page, with the actual error.

Common responses:

| Status | Meaning | The client's behaviour |
| --- | --- | --- |
| 200 | Records returned | — |
| 202 | Job exceeded the 60s sync budget | Transparently switches to polling the snapshot |
| 400 | Bad dataset ID or malformed input | Not retried — retrying spends quota for the same answer |
| 401 | Bad or missing key | Not retried |
| 429 | Rate limited | Retried, honouring `retry-after` |
| 5xx | Bright Data side | Retried with exponential backoff |

---

## 5 · Endpoints used

For reference, and so a future maintainer can check them against the docs.

### Synchronous scrape

```
POST https://api.brightdata.com/datasets/v3/scrape?dataset_id=gd_...&format=json
Authorization: Bearer $KEY
Content-Type: application/json

{ "input": [{ "url": "..." }], "limit_per_input": 20 }
```

Returns 200 with records, or 202 with a `snapshot_id` if the job outlives the
API's one-minute budget.

### Asynchronous trigger

```
POST https://api.brightdata.com/datasets/v3/trigger?dataset_id=gd_...&type=discover_new&discover_by=keyword
```

Returns `{ "snapshot_id": "..." }`.

### Snapshot progress

```
GET https://api.brightdata.com/datasets/v3/progress/{snapshot_id}
```

Returns `status: starting | running | ready | failed | canceled`.

### Snapshot download

```
GET https://api.brightdata.com/datasets/v3/snapshot/{snapshot_id}?format=json
```

Results are retained for 16 days.

### Web Unlocker

```
POST https://api.brightdata.com/request
{ "zone": "your_zone", "url": "https://...", "format": "raw" }
```

Returns the page as a browser would see it.

---

## 6 · Cost and rate control

Bright Data bills per record for Scraper API and per request for Web Unlocker,
so collection frequency is money.

Controls, per source:

```sql
update public.source_configuration
set collection_frequency = 3600,   -- seconds between polls
    limit_per_input = 20           -- records per URL or keyword
where configuration_id = '...';
```

And a global brake — disable a source without deleting its history:

```sql
update public.source_configuration set is_enabled = false where ...;
```

The collect stage handles at most 10 due sources per tick, and advances
`next_due_at` whether or not collection succeeded. That last part matters: a
permanently broken source whose schedule was left in the past would monopolise
every subsequent tick.

---

## 7 · Legal and ethical footing

Not boilerplate — this platform collects political speech, and that carries
obligations beyond "the API returned it".

**Collect from public sources only.** Everything the platform is designed for —
government communication, news, public forum posts — is publicly published. Do
not configure it against anything requiring a login, and do not supply
credentials to Bright Data to reach one.

**Respect the terms of the sites you collect from.** Bright Data's infrastructure
makes collection technically possible; it does not make it permitted. That
judgement is yours and your institution's.

**The platform will not build person-level profiles, by construction.**
`@`-handles are dropped at tokenisation and no PERSON entities are extracted.
Do not work around this — a searchable index of what named individuals said,
scored for sentiment, is a different artefact with different consequences from
the one this project describes.

**Get ethics approval before collecting real data for research.** A university
project analysing political discourse will normally need it. Simulation mode
exists so the platform can be built, demonstrated and examined without collecting
anything at all.

**Retention.** The corpus stores full document text. Decide a retention period
and enforce it; the schema has `collected_at` on every document to make that a
one-line delete.
