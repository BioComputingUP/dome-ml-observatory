# Running the Observatory locally

The [README](../README.md#running-it-locally) has the two commands. This page has the rest: both
modes in full, the ports, what the offline sample is, and the two things that break the stack
quietly.

Docker is the recommended way to run the service and the one this page documents, in two modes:
against the corpus database, or self-contained on a bundled 200-record sample. Both start the same
two containers with the same command; the only difference is what `MONGODB_URI` points at.

Running the apps directly with npm is also supported — see
[working on the code](../CONTRIBUTING.md#working-on-the-code) for development, and
[deploying without Docker](../CONTRIBUTING.md#deploying-without-docker) for a deployment in that shape.

Both need a `.env` first: `cp .env.example .env`.

```bash
# Mode A -- against the corpus database. Set MONGODB_URI to the corpus host.
# That host is reachable only from the hosting institution's network, so you need
# the University of Padua VPN. It is shared out of band, not through this repository.
docker compose -f docker-compose-local.yml up --build

# Mode B -- self-contained, no VPN and no network access to anything.
# Set MONGODB_URI=mongodb://mongo:27017 in .env first. Starts a throwaway MongoDB
# and seeds it with the sample fixture.
docker compose -f docker-compose-local.yml --profile offline up --build
```

Then open **http://localhost:8080**. `/api/*` returns 502 for the first 40–50 seconds while the
backend warms its caches, which is expected.

```bash
# Same again without rebuilding the images -- much faster once built.
docker compose -f docker-compose-local.yml up
docker compose -f docker-compose-local.yml --profile offline up

# Run in the background, then follow the logs.
docker compose -f docker-compose-local.yml up --build -d
docker compose -f docker-compose-local.yml logs -f

# Stop and remove. Repeat the --profile offline flag, or the mongo containers are left behind.
docker compose -f docker-compose-local.yml down
docker compose -f docker-compose-local.yml --profile offline down -v
```

**Prerequisites.** Docker with a Compose v2 CLI — `docker compose`, space-separated. Node is not
needed to run the service *this way* — only to work on the code, or to run it without Docker (see
[`CONTRIBUTING.md`](../CONTRIBUTING.md#working-on-the-code)). Both images build from the repo root as
context, because each needs `schema/`, which sits outside its own directory.

| Service | Host port | Container port |
|---|---|---|
| `observatory-ui` | 8080 | 80 — the only browser-facing origin |
| `observatory-ws` | 3000 | 3000 — for `curl`ing the API directly; the browser never uses it |

Mode A still comes up if the database is unreachable: `/api/health` returns 200,
`/api/health/ready` returns 503, and the frontend serves.

Mode B is what makes the repository runnable on any machine. The `offline` profile adds a throwaway
MongoDB, then [`offline-database/seed.sh`](../offline-database/seed.sh) seeds it from the tracked
fixture ([`observatory-ui/fixtures/sample-records.json`](../observatory-ui/fixtures/sample-records.json))
and stamps each record's `record_modified` and builds the same three indexes the real collection carries. It is a demo dataset, not a mirror of
production, and it is ephemeral: `down` discards it and the next `up` reseeds. It defaults to
`mongo:7` for multi-architecture support while production runs MongoDB 4.2, so it is not a
version-parity environment; override with `MONGO_IMAGE` for closer parity.

Two things will break the stack quietly if changed:

- **The service name `observatory-ws` and container port `3000` are a hard contract.**
  [`observatory-ui/nginx.conf`](../observatory-ui/nginx.conf) hardcodes `observatory-ws:3000` as its
  proxy upstream. That pairing appears in three uncoupled places — the Compose service name, `PORT`
  in `.env`, and the nginx config — and nothing keeps them in sync.
- **A user-defined network is required.** nginx resolves the backend at request time via Docker's
  embedded DNS, which only resolves service names on a user-defined network, not the default
  `bridge`.

**API.** Read-only REST under `/api`, browsable as Swagger at
[`/api/docs`](https://observatory.dome-ml.org/api/docs). Routes, limits, the whole-corpus export
loop and the environment variables are in [`observatory-ws/README.md`](../observatory-ws/README.md).
