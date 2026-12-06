# DOME Observatory

[![CI](https://github.com/BioComputingUP/dome-ml-observatory/actions/workflows/ci.yml/badge.svg)](https://github.com/BioComputingUP/dome-ml-observatory/actions/workflows/ci.yml)

A searchable database of AI/ML methods-paper metadata, live at
[observatory.dome-ml.org](https://observatory.dome-ml.org/) and one of the
[DOME-ML](https://dome-ml.org/) family of services alongside the
[DOME Registry](https://registry.dome-ml.org/). Over 800,000 publications have been screened and
more than 360,000 classified as AI/ML methods papers, cross-linked to
[Europe PMC](https://europepmc.org/). Most classifications come from LLM processing, using a method
validated against a hand-annotated expert benchmark before being scaled; over 6,000 records are
human-curated or DOME Registry-confirmed, and the rest are not individually curator-reviewed.
<!-- corpus-figures: rounded down so they stay true between loads; on 2026-09-26 the corpus held
876,324 screened, 367,348 AI/ML methods papers and 6,179 human or Registry decisions. The site
itself states the live figures. -->

## Architecture

Two independent apps and the published schema, in one repository.

| Part | Stack | Role |
|---|---|---|
| [`observatory-ui/`](observatory-ui/) | Angular 22, Bootstrap 5.3, Vitest | The website: a static single-page app served by nginx. No runtime configuration of any kind. |
| [`observatory-ws/`](observatory-ws/) | NestJS 11, Mongoose 8, Jest | The read-only API, and the only process here that opens a database connection: REST, OAI-PMH, an MCP server and per-record JSON-LD. See its [README](observatory-ws/README.md). |
| [`schema/`](schema/) | JSON Schema and controlled vocabularies | The published record schema, one folder per release, and a build-time input to both apps. See its [README](schema/README.md). |
| [`metadata/`](metadata/) | DCAT 3 and schema.org | The corpus described once per release, served at `/api/catalog`. See its [README](metadata/README.md). |

The data is produced by the sister repository,
[`dome-ml-observatory-triage`](https://github.com/BioComputingUP/dome-ml-observatory-triage), which
is the only writer to the database. This repository only reads it.

The website uses relative URLs only, so it must be served from a domain root with the API at `/api`
on the same origin.

## Using the service

| | |
|---|---|
| Website | [observatory.dome-ml.org](https://observatory.dome-ml.org/) |
| REST API | `/api`, documented at [`/api/docs`](https://observatory.dome-ml.org/api/docs); whole-corpus export at `/api/export` |
| Bulk download | Each corpus release on Zenodo: [10.5281/zenodo.22259905](https://doi.org/10.5281/zenodo.22259905) |
| Harvesting | OAI-PMH 2.0 at `/api/oai`, sitemaps at `/sitemap.xml`, the catalogue at `/api/catalog` |
| AI assistants | A Model Context Protocol server at `/api/mcp` (read-only tools over the same data) |

Routes, limits and the export loop are in [`observatory-ws/README.md`](observatory-ws/README.md).

## Running it locally

Docker is all it needs. Copy the configuration first: `cp .env.example .env`.

```bash
# Self-contained: a throwaway MongoDB seeded with a 200-record sample. No VPN, no network.
# Set MONGODB_URI=mongodb://mongo:27017 in .env first.
docker compose -f docker-compose-local.yml --profile offline up --build

# Against the corpus database: set MONGODB_URI to the corpus host (University of Padua VPN).
docker compose -f docker-compose-local.yml up --build
```

Then open **http://localhost:8080**. `/api/*` answers 502 for the first 40 to 50 seconds while the
API warms its caches.

[`docs/running-locally.md`](docs/running-locally.md) has the details: ports, background runs,
stopping, the sample data, and the two settings that break the stack quietly if changed. To work
on the code with npm instead, see [`CONTRIBUTING.md`](CONTRIBUTING.md#working-on-the-code).

## Production deployment

CI builds both images and pushes them to the lab registry after every green push to `main`. It
never deploys. Production changes only when someone runs:

```bash
docker -c $remote_context compose -f docker-compose-prod.yml up -d --pull always
```

Read [`CONTRIBUTING.md`](CONTRIBUTING.md#production-deployment) first: that command sends the
`.env` of the machine it runs on to production. Both containers are capped in memory, CPU and log
size, because the host is shared.

## Tests and CI

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs lint, tests, builds, both Docker images
and schema validation on every pull request and every push to `main`. It reports on the commit; it
does not block a push. The same gates run locally in seconds: see
[`CONTRIBUTING.md`](CONTRIBUTING.md#gates).

## Analytics

Page views are counted by the lab's self-hosted Matomo: cookieless, IP-anonymised and hosted in the
EU, so there is no consent banner. API requests are not tracked. The switches, and what turning API
tracking on involves, are in [`docs/analytics.md`](docs/analytics.md).

## Support

- **[contact@dome-ml.org](mailto:contact@dome-ml.org)** reaches the team: questions about the
  data, collaborations, or a request to correct or remove a record.
- **[dome-support@googlegroups.com](https://groups.google.com/g/dome-support)** is the Google
  Group, for release announcements and discussion between people using the corpus.
- **[Open an issue](https://github.com/BioComputingUP/dome-ml-observatory/issues/new/choose)** for
  anything worth a public trail. There is a short form for each kind of report.

The site's [Support page](https://observatory.dome-ml.org/about/support) has the same routes and an
FAQ on the search behaviours that surprise people most.

## Further reading

| | |
|---|---|
| [`observatory-ws/README.md`](observatory-ws/README.md) | The API reference, environment variables, database expectations and FAIR metadata |
| [`schema/README.md`](schema/README.md), [`schema/CHANGELOG.md`](schema/CHANGELOG.md) | The record schema and vocabularies, how releases are versioned, and what each release changed |
| [`CONTRIBUTING.md`](CONTRIBUTING.md), [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) | How to propose a change, the npm workflow, the local gates and the conventions |
| [`AGENTS.md`](AGENTS.md) | Working conventions and a record of what has gone wrong before. Read it before changing code, whether you are a person or an AI coding agent |
| [`SECURITY.md`](SECURITY.md) | How to report a security problem |
| [Issues](https://github.com/BioComputingUP/dome-ml-observatory/issues) | What is still open, across both repositories |

## Licence and citation

The source code is MIT ([`LICENSE`](LICENSE)). The classifications and model details this project
adds are CC BY 4.0; [`LICENSING.md`](LICENSING.md) says how the two divide the repository. The
underlying bibliographic metadata and abstracts come largely from Europe PMC and keep their own
terms; full text is linked, never hosted. Cite with [`CITATION.cff`](CITATION.cff).
