# observatory-ws

The DOME Observatory backend: a read-only API over the corpus, built with NestJS 11 and Mongoose 8.
It serves the same data four ways: REST, OAI-PMH, a Model Context Protocol (MCP) server, and
per-record JSON-LD. It is the only process in this repository that opens a database connection.

To run it, see [Running it locally](../README.md#running-it-locally) in the root README — Docker
starts this service and the frontend together. For the npm dev-server workflow, see
[`CONTRIBUTING.md`](../CONTRIBUTING.md#backend).

## API

All routes sit under `/api`. Everything is read-only — the service issues no writes. The live
service serves the same reference as Swagger UI at
[observatory.dome-ml.org/api/docs](https://observatory.dome-ml.org/api/docs).

| Route | Purpose |
|---|---|
| `GET /api/health` | Liveness. Never touches the database. This is the container healthcheck target. |
| `GET /api/health/ready` | Readiness. Pings the database; returns db/collection name, estimated document count and the active schema version. |
| `GET /api/records` | Paginated search. All filter params mirror the frontend's URL params exactly. |
| `GET /api/records/:pid` | Single record. `pid` is a UUID5 string, not an ObjectId. |
| `GET /api/export` | Whole-corpus retrieval as NDJSON, keyset-paginated on `_id`. No result window; takes every `/api/records` filter. |
| `GET /api/records/:pid/jsonld` | The record as schema.org / Bioschemas JSON-LD: the Observatory record (CC BY 4.0) and the article it describes, as separate nodes. See [FAIR metadata](#fair-metadata). |
| `GET /api/records/:pid/linkset` | FAIR Signposting links for the record page, as an RFC 9264 linkset. |
| `GET /api/catalog` | The corpus as DCAT 3 / schema.org JSON-LD: catalogue, dataset series, current release, API. 404 until a release is published in `metadata/`. |
| `GET /api/sitemap`, `/api/sitemaps/pages`, `/api/sitemaps/records/:n` | Sitemap index, the site's pages, and positive record pages 50,000 at a time. Public at `/sitemap.xml`, `/sitemaps/pages.xml` and `/sitemaps/records-<n>.xml` through nginx. |
| `GET`, `POST /api/oai` | OAI-PMH 2.0 over the positives in Dublin Core (`oai_dc`), datestamped by `record_modified`. |
| `GET /api/stats` | Corpus headline figures and facet counts. Cached 24 h. |
| `GET /api/facets/:field` | Typeahead for `journal`, `preprint_server`, `mesh_headings`, `pub_types`, `license`, `data_resource`, `model_type`. Served from an in-memory cache — no database round trip. |
| `GET /api/journals` | Journals ranked by AI/ML methods-paper count or share. |
| `GET /api/journals/detail?journal=` | One journal: totals, year series, rank. |
| `GET /api/insights/models[?journal=]` | Model families, paradigms, model use and model types by year; journal and domain profiles by family. Enriched papers only. |
| `GET /api/insights/data[?resource=]` | Data resources linked by AI/ML methods papers, by year and link route, with designations (vocab/data-resources.json); one resource's detail. |
| `POST /api/mcp` | The Model Context Protocol server, for AI assistants. See [MCP server](#mcp-server). |
| `GET /api/docs` | Swagger UI. `/api/docs-json` for the raw OpenAPI document. |

### Limits

Enforced server-side. They exist to stop one runaway client degrading a shared database host, not
to ration access — pulling the entire corpus through this API is supported.

- **1200 requests/minute per client IP** over a rolling 60 s window; 429 above it. One budget
  across all endpoints, not one per endpoint. Health checks are exempt.
- **`/api/export` has its own 60/minute budget**, because one request there returns up to 1000
  records. A separate bucket, so an export cannot starve ordinary search traffic. In practice the
  client's bandwidth binds first: the full corpus is **roughly 4 GB** (2026-09-25) and a
  whole-corpus walk is measured in hours, not minutes. Filter it down if you do not need all of it.
  <!-- corpus-figures: export size and harvest time, refreshed after each load. -->
- **`/api/oai` has its own 120/minute budget**, for the same reason: a harvest is a long run of
  sequential requests. At 200 records a page, the positives take about a quarter of an hour.
- **`/api/mcp` has its own 120/minute budget**, so an assistant's calls never spend the website's.
- **Result window capped at 10,000 on `/api/records`** — `page × pageSize > 10000` returns 400
  rather than silently truncating. A *browsing* limit specific to that endpoint, forced by
  MongoDB 4.2's sort ceiling, and the reason `/api/export` exists. Export has no window.
- **Query budget** 5 s for filter-only queries, 20 s for free-text (`q=`), 30 s per export chunk.
- **Free text (`q=`)** matches whole words and their inflections from the text index (`cell` finds
  cells and cellular, not excellent); words are AND-ed, `"quotes"` keep a phrase together, a
  trailing `*` matches word beginnings (`neuro*`, on the slower scan path), a method name or
  acronym in the published vocabulary is also searched under its other spellings (`svm`, support
  vector machine), and a DOI, PMID or PMCID is looked up directly. The response's `search.matched`
  says which of these answered, and `search.expansions` which spellings were added.
- **503, not 500,** when the database is unreachable. Safe to retry with backoff.
- **503 with `Retry-After: 5` when the service is busy.** Past 100 requests in progress
  (`MAX_IN_FLIGHT`) it refuses new ones at once instead of queueing them, so a burst cannot leave it
  unreachable after the burst ends. Health checks are never refused.

### Walking the corpus

A cursor loop — repeat until `X-Next-Cursor` stops coming back:

```bash
cursor=""
while :; do
  curl -sD headers.txt "https://observatory.dome-ml.org/api/export?class=positive&limit=1000${cursor:+&cursor=$cursor}" >> corpus.ndjson
  cursor=$(grep -i '^x-next-cursor:' headers.txt | tr -d '\r' | cut -d' ' -f2)
  [ -n "$cursor" ] || break
done
```

## MCP server

`POST /api/mcp` speaks the Model Context Protocol over Streamable HTTP, so an AI assistant can query
the corpus directly. It is stateless and every reply is plain JSON: no session ids, no server-sent
events, no long-lived connection. A `GET` answers 405.

Seven read-only tools, each a thin wrapper over the service behind the matching REST route:
`search_papers`, `get_paper`, `corpus_stats`, `facet_values`, `list_journals`, `journal_detail` and
`data_resource`. `tools/list` returns each one's input schema. The site's
[API page](https://observatory.dome-ml.org/download/api#mcp) shows how to connect a client.

## Environment variables

All configuration is environment variables; the frontend needs none. Every value is validated at
boot, so a missing or malformed one fails startup immediately, naming the offending variable,
rather than failing on the first request that needs it.

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `MONGODB_URI` | yes | — | Connection string. The server is treated as a standalone (not a replica set), with a 5 s server-selection timeout and a pool of 10. |
| `MONGODB_DB` | yes | — | Database name. |
| `MONGODB_COLLECTION` | yes | — | The corpus collection. The only other collection read is `JournalTotals`, whose name is fixed by the schema release. |
| `PORT` | no | `3000` | Must stay `3000` under the shipped Compose/nginx pair — nginx hardcodes `observatory-ws:3000` as its proxy upstream. |
| `FRONTEND_URL` | no | `http://localhost:4200` | CORS origin allowlist. Never `*`. |
| `MONGO_MAX_TIME_MS` | no | `5000` | `maxTimeMS` for filter-only queries, so a slow query fails fast instead of holding a connection on a shared host. |
| `MONGO_SEARCH_MAX_TIME_MS` | no | `20000` | Larger budget, applied only when `q=` is present. |
| `MONGO_EXPORT_MAX_TIME_MS` | no | `30000` | Budget for one `/api/export` chunk, which is up to 1000 documents rather than 25. |
| `RATE_LIMIT_PER_MINUTE` | no | `1200` | Requests per minute per client IP, one budget across all endpoints. |
| `EXPORT_RATE_LIMIT_PER_MINUTE` | no | `60` | Separate budget for `/api/export`, so a corpus walk cannot starve search traffic. |
| `OAI_RATE_LIMIT_PER_MINUTE` | no | `120` | Separate budget for `/api/oai`, so a harvester neither starves nor is starved by other traffic. |
| `MCP_RATE_LIMIT_PER_MINUTE` | no | `120` | Separate budget for `/api/mcp`. |
| `TRUST_PROXY_HOPS` | no | `1` | Reverse proxies in front of the service: 1 behind the UI's nginx alone, 2 in production. See below. |
| `MAX_IN_FLIGHT` | no | `100` | Requests in progress before the service answers 503 with `Retry-After` instead of queueing. |
| `PUBLIC_ORIGIN` | no | `https://observatory.dome-ml.org` | The origin every published URL names: JSON-LD ids, sitemap locations, the OAI-PMH `baseURL`. Set it only for a staging or local stack. |
| `MATOMO_TOKEN` | no | unset | Turns on API request tracking, and is the only credential this service has. Unset, no tracker is built and no host is contacted. See [`docs/analytics.md`](../docs/analytics.md). |
| `MATOMO_SITE_ID` | with a token | — | The Matomo site the requests are recorded under. |
| `MATOMO_URL`, `MATOMO_PUBLIC_ORIGIN` | no | the lab's Matomo; the production site | Where tracking is sent, and the origin recorded for each request. |

Two `.env.example` files exist and carry the same variables: the root one feeds the Compose file's
`env_file`, and [`observatory-ws/.env.example`](.env.example) is what non-Docker local dev reads
(the npm scripts `chdir` into `observatory-ws/`, so that is where `@nestjs/config` looks). **Update
both if either changes.**

The service binds `0.0.0.0` and expects to sit behind a proxy forwarding `X-Forwarded-For`. It sets
`trust proxy` to `TRUST_PROXY_HOPS` (default **1**, the UI's nginx). Production has the host's own
proxy in front as well and needs **2**. Set it lower than the real number of proxies and every client
shares the nearest proxy's rate-limit bucket; set it higher and a client can spoof
`X-Forwarded-For` and evade the limit.

## Database expectations

Two read-only collections in one database, on MongoDB 4.2: the corpus (`Content`) and, from schema
v1.10.0, `JournalTotals`, one small document per journal that the Journals page divides by. The
service never writes, never changes schema, and never touches any other database on the host. It
also never creates a collection or an index (`autoCreate` and `autoIndex` are off), so a missing
collection stays missing instead of appearing empty.

Three indexes carry the search, browse and harvest load. The backend checks for the text index at
boot and falls back to a slower regex path if it is absent, so their absence degrades performance
rather than breaking anything — but **if the collection is ever dropped and reloaded, all three go
with it and need recreating**:

```js
db.Content.createIndex(
  { "publication_metadata.title": "text",
    "publication_metadata.abstract": "text",
    "publication_metadata.authors": "text" },
  { name: "positives_text",
    partialFilterExpression: { "llm_classification.classification": "positive" },
    weights: { "publication_metadata.title": 10,
               "publication_metadata.authors": 5,
               "publication_metadata.abstract": 1 },
    background: true });

db.Content.createIndex(
  { "llm_classification.classification": 1, "publication_metadata.year": -1, _id: 1 },
  { name: "class_year_id", background: true });

db.Content.createIndex(
  { record_modified: 1, _id: 1 },
  { name: "record_modified_positive",
    partialFilterExpression: { "llm_classification.classification": "positive" },
    background: true });
```

Measured on the live collection: `class_year_id` builds in ~4 s for ~37 MB; `positives_text` takes
~3 minutes for ~390 MB, plus roughly 1 GB of transient sort files. Both use `background: true`, and
the collection stayed readable throughout the build. `record_modified_positive` (schema v1.6.0)
is the keyset OAI-PMH and the record sitemaps page by; without it every harvest page sorts the
positives. The sister repository's `ensure_indexes.py` owns all three definitions.

## FAIR metadata

The documents stay the validated, versioned shape the sister repository writes. Every metadata
standard is a projection of a stored document, computed on request in `src/metadata/` and
`src/oai/`, so nothing is stored twice and a mapping change is never a data migration.

| Level | Standard | Where |
|---|---|---|
| A record | schema.org + Bioschemas, with DCMI terms and PROV, in JSON-LD | `/api/records/:pid/jsonld`; embedded on the record page; served for `Accept: application/ld+json` on `/record/:pid` (nginx) |
| A record | FAIR Signposting | `Link` headers on `/record/:pid` (nginx); `/api/records/:pid/linkset` |
| A record | Dublin Core (`oai_dc`) over OAI-PMH 2.0 | `/api/oai` |
| The corpus | DCAT 3 and schema.org `Dataset` | `/api/catalog`, from `metadata/` (built by the sister repository at each release); embedded on the home and bulk-download pages |
| Crawling | Sitemaps | `/sitemap.xml` and the files it lists (nginx), `robots.txt` |

What the projections hold to:

- **The record and the article are different things with different licences.** The record node --
  the screening verdict, vocabulary terms as EDAM / MeSH / ontology IRIs, provenance -- is CC BY 4.0.
  The article node carries Europe PMC's metadata under the article's own licence. `oai_dc` cannot
  keep them apart, so its `rights` says so and it leaves the abstract out.
- **Internal processing fields are never published**: the model's rationale, token counts, parse
  status, and `enrichment_history` (schema v1.8.0, the superseded enrichment snapshots). The last is
  also withheld from `/api/records`, `/api/records/:pid` and `/api/export`, which otherwise serve the
  stored document as it is: every query that returns whole documents passes
  `PUBLIC_RECORD_PROJECTION` (`src/records/schemas/record.schema.ts`).
- **Only positives are advertised.** The sitemap and OAI-PMH list them; every other record page still
  resolves and serves JSON-LD but carries `noindex`. OAI-PMH declares `deletedRecord=transient`: a
  record reclassified out of the positives simply leaves.
- **Datestamps are `record_modified`** (schema v1.6.0), which the write side moves only when a
  harvested value changes. Paging is keyset over `(record_modified, _id)` on the
  `record_modified_positive` index -- see `src/metadata/record-keyset.ts`.
- **Vocabulary IRIs come from the deployed release's `vocab/`.** `PROJECTED_PATHS` in
  `src/metadata/record-view.ts` lists every document path the projections read, and a test checks
  each exists in the `schema/CURRENT` release, so a field renamed upstream fails CI, not the
  published metadata.
- **`PUBLIC_ORIGIN`** is the origin every published URL names.

The specs expand the JSON-LD and check every term against schema.org, DCMI and PROV, and validate
every OAI-PMH and sitemap response against the protocols' XSDs, offline (`test-fixtures/`).

## Startup behaviour

The service warms in-memory caches against the database before it calls `listen()` — facet values,
the corpus stats aggregation, and the journals table. So `/api/*` returns 502 behind the frontend
proxy for roughly the first 40–50 seconds after start. The stats and journals tables then refresh
at most once every 24 h **in the background**: past the TTL the last table keeps answering while
one rebuild runs (each logs a `... built` line), so no request after boot ever waits on an
aggregation. The other caches (counts, term frequencies, OAI, sitemaps) hold for 24 h and refill
on the request. The caches keyed by what a client asks for (counts, term frequencies, ranked
search heads) each have a maximum number of entries and evict the oldest past it, so memory stays
bounded whatever is asked.

The container healthcheck is liveness only: a database blip makes individual requests fail rather
than restart-looping the container. With the database unreachable the process still starts and
stays up — `/api/health` returns 200 and `/api/health/ready` returns 503.
