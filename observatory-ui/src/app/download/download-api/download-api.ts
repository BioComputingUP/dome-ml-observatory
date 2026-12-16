import { afterNextRender, Component, computed, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { catchError, of } from 'rxjs';
import { RecordsService } from '../../core/records.service';
import { FALLBACK_SCHEMA_VERSION, versionNumber } from '../../core/schema-links';

interface EndpointParam {
  name: string;
  type: string;
  note: string;
}

interface Endpoint {
  method: 'GET';
  path: string;
  summary: string;
  params?: EndpointParam[];
  example: string;
}

interface Limit {
  icon: string;
  title: string;
  value: string;
  detail: string;
}

@Component({
  selector: 'app-download-api',
  imports: [RouterLink],
  templateUrl: './download-api.html',
  styleUrl: './download-api.scss',
})
export class DownloadApi {
  // Root-relative, not absolute. Both documents are served by the API itself, so they resolve
  // against whatever origin is serving the app: through proxy.conf.json in `ng serve`, through
  // nginx's `location /api/` rule in the container, and against the public host in production --
  // with no second place to update when the deployment host changes. Hardcoding the production
  // origin here previously made both links dead in local development.
  readonly swaggerUrl = '/api/docs';
  readonly openApiSpecUrl = '/api/docs-json';

  constructor() {
    // A link to /download/api#mcp (the home page has one) lands on the MCP section. The router
    // does not scroll to fragments, so this does, once the section exists. Same as about-support.
    const route = inject(ActivatedRoute);
    afterNextRender(() => {
      const fragment = route.snapshot.fragment;
      if (fragment) document.getElementById(fragment)?.scrollIntoView({ block: 'start' });
    });
  }

  private readonly stats = toSignal(
    inject(RecordsService).getFacetStats().pipe(catchError(() => of(null))),
    { initialValue: null },
  );

  /** The example responses carry the corpus's real figures, read from GET /api/stats as the page
   *  renders rather than written in here: a reader comparing an example with the home page, or
   *  with the call they just made, must not find two different corpora. '…' until it answers. */
  readonly endpoints = computed<Endpoint[]>(() => {
    const stats = this.stats();
    const corpus = stats?.corpus;
    const n = (value: number | undefined): string => (value === undefined ? '…' : String(value));
    const schemaVersion = versionNumber(stats?.schema_version ?? FALLBACK_SCHEMA_VERSION);
    return [
      {
        method: 'GET',
        path: '/api/health',
        summary: 'Liveness check. It does not touch the database, so it answers even when the database is down.',
        example: '{ "status": "ok" }',
      },
      {
        method: 'GET',
        path: '/api/health/ready',
        summary: 'Readiness check. Confirms the database connection is live and names the collection it reads.',
        example:
          `{\n  "status": "ok",\n  "mongo": { "db": "dome_observatory", "collection": "Content", "estimatedCount": ${n(corpus?.total)} },\n  "schemaVersion": "v${schemaVersion}"\n}`,
      },
      {
        method: 'GET',
        path: '/api/records',
        summary: 'Paginated search over the corpus. The parameters are the same as the Search page’s, so the query string of a search results URL works here unchanged.',
        params: [
          { name: 'q', type: 'string', note: 'Free text over title, abstract and authors. Every word must match. Use "quotes" for a phrase and a trailing * to match the start of a word. A DOI, PMID or PMCID finds that paper.' },
          { name: 'class', type: 'positive,negative,undeterminable', note: 'Comma-separated. Absent defaults to positive.' },
          { name: 'oa', type: 'boolean', note: 'Open access only.' },
          { name: 'ft', type: 'boolean', note: 'Full text available.' },
          { name: 'year', type: '2020-2026', note: 'Inclusive range, either bound optional.' },
          { name: 'lic', type: 'string(s)', note: 'Licence values. Repeatable (lic=A&lic=B), each matched verbatim.' },
          { name: 'jrnl', type: 'string(s)', note: 'Journal names. Repeatable, matched verbatim. A name may contain a comma.' },
          { name: 'mesh', type: 'string(s)', note: 'MeSH headings. Repeatable, matched verbatim.' },
          { name: 'kw', type: 'string(s)', note: 'Author keywords, exact match. Repeatable.' },
          { name: 'ptype', type: 'string(s)', note: 'Publication types. Repeatable.' },
          { name: 'd1, d2, d3', type: 'string(s)', note: 'Domain at levels 1 to 3 (EDAM topics). See the published vocabularies.' },
          { name: 'para', type: 'string(s)', note: 'Learning paradigm.' },
          { name: 'fam', type: 'string(s)', note: 'Model family.' },
          { name: 'use', type: 'string(s)', note: 'Model use: whether the paper trains its own model or reuses one.' },
          { name: 'mt', type: 'string(s)', note: 'Model type.' },
          { name: 'dl', type: 'string(s)', note: 'Linked data resources, such as pdb, geo or zenodo. A record matches if it links to any of them.' },
          { name: 'enriched', type: 'boolean', note: 'Only records with model details.' },
          { name: 'sort', type: 'relevance | year_desc | year_asc | citations_desc | citations_asc', note: 'Defaults to relevance. Sorting by year leaves out records with no year.' },
          { name: 'page, pageSize', type: 'integer', note: 'Page number and page size. The page size is at most 100.' },
        ],
        example:
          `{\n  "page": 1,\n  "pageSize": 25,\n  "total": ${n(corpus?.positive)},\n  "totalRelation": "eq",\n  "items": [ { "_id": "8b720ad0-...", "publication_metadata": { "title": "..." }, "...": "..." } ]\n}`,
      },
      {
        method: 'GET',
        path: '/api/records/:pid',
        summary: 'A single record by its PID (the same identifier used in /record/:pid URLs).',
        example: `{ "_id": "8b720ad0-8cf7-5304-a016-3b15feae2815", "schema_version": "${schemaVersion}", "...": "..." }`,
      },
      {
        method: 'GET',
        path: '/api/export',
        summary:
          'Records as NDJSON, one chunk at a time, for any filtered slice or the whole corpus. It pages on a cursor instead of page numbers, so there is no result window. Send the X-Next-Cursor header of each response as cursor in the next request, and stop when the header is missing. Records come in ascending _id order. Free text (q=) is not supported here.',
        params: [
          { name: 'cursor', type: 'string', note: 'The _id to resume after, from the previous response’s X-Next-Cursor header. Omit for the first chunk.' },
          { name: 'limit', type: 'integer', note: 'Records per chunk, up to 1000. Defaults to 1000.' },
          { name: '(all /api/records filters)', type: '', note: 'class, year, jrnl, mesh, lic, ptype, d1 to d3, para, fam, use, mt, dl, oa, ft and enriched all work here.' },
        ],
        example:
          'curl -sD headers.txt \'/api/export?class=positive&limit=1000\' >> corpus.ndjson\n' +
          '# then repeat with &cursor=<X-Next-Cursor from headers.txt> until that header is gone\n' +
          '{"_id":"02203bf8-5451-59f8-aab6-678bff8754ca","publication_metadata":{...}}',
      },
      {
        method: 'GET',
        path: '/api/records/:pid/jsonld',
        summary:
          'A record as schema.org and Bioschemas JSON-LD. The graph has two nodes. One is the Observatory’s record of the paper, with its classification, vocabulary terms as EDAM and MeSH identifiers, and provenance, under CC BY 4.0. The other is the article itself, with its Europe PMC metadata, under the article’s own licence. A record page returns the same document when asked for Accept: application/ld+json, and its Link headers point here.',
        example:
          '{\n  "@context": { "@vocab": "https://schema.org/", "...": "..." },\n  "@graph": [\n    { "@id": "https://observatory.dome-ml.org/record/8b720ad0-...", "@type": "CreativeWork", "about": { "@id": "https://doi.org/10.3389/fimmu.2025.1608262" }, "license": "https://creativecommons.org/licenses/by/4.0/" },\n    { "@id": "https://doi.org/10.3389/fimmu.2025.1608262", "@type": "ScholarlyArticle", "name": "..." }\n  ]\n}',
      },
      {
        method: 'GET',
        path: '/api/catalog',
        summary:
          'The corpus described in DCAT 3 and schema.org. It covers the catalogue, the corpus as a dataset series, the current release with its counts and provenance, and this API as a data service.',
        example:
          '{\n  "@graph": [\n    { "@id": "https://observatory.dome-ml.org/#catalog", "@type": ["dcat:Catalog", "DataCatalog"] },\n    { "@id": "https://observatory.dome-ml.org/download/bulk#corpus", "@type": ["dcat:DatasetSeries", "Dataset"] },\n    "..."\n  ]\n}',
      },
      {
        method: 'GET',
        path: '/api/oai',
        summary:
          'OAI-PMH 2.0 harvesting of the AI/ML methods papers in Dublin Core (oai_dc). Harvests can be incremental, by the date each record last changed. POST works too. Identifiers have the form oai:observatory.dome-ml.org:<PID>. Follow resumptionToken to the end of a list.',
        params: [
          { name: 'verb', type: 'Identify | ListMetadataFormats | ListIdentifiers | ListRecords | GetRecord | ListSets', note: 'Required. The repository has no sets.' },
          { name: 'metadataPrefix', type: 'oai_dc', note: 'Required by ListIdentifiers, ListRecords and GetRecord.' },
          { name: 'from, until', type: 'YYYY-MM-DD or YYYY-MM-DDThh:mm:ssZ', note: 'Inclusive datestamp range; both at the same granularity.' },
          { name: 'identifier', type: 'string', note: 'For GetRecord and ListMetadataFormats.' },
          { name: 'resumptionToken', type: 'string', note: 'From the previous response; excludes every other argument.' },
        ],
        example:
          "curl '/api/oai?verb=ListRecords&metadataPrefix=oai_dc&from=2026-09-01'\n" +
          '<OAI-PMH ...><ListRecords><record><header><identifier>oai:observatory.dome-ml.org:8b720ad0-...</identifier><datestamp>2026-09-15T18:30:00Z</datestamp></header> ...',
      },
      {
        method: 'GET',
        path: '/api/facets/:field',
        summary: 'Suggestions for a filter field, as used by the Search page’s type-ahead boxes. The fields are journal, preprint_server, mesh_headings, pub_types, license, data_resource and model_type. Author keywords are left out because there are hundreds of thousands of them.',
        params: [
          { name: 'q', type: 'string', note: 'Substring to filter suggestions by, case-insensitive.' },
          { name: 'limit', type: 'integer', note: 'Most suggestions to return. Defaults to 20.' },
        ],
        example: '["Nature Methods", "Nature Machine Intelligence", "Nature Biotechnology"]',
      },
      {
        method: 'GET',
        path: '/api/stats',
        summary: 'Headline figures and filter counts for the whole corpus, the same numbers the Search page shows. Cached on the server and refreshed at most once a day.',
        example:
          `{\n  "generated": "${stats?.generated ?? '…'}",\n  "schema_version": "v${schemaVersion}",\n  "corpus": { "total": ${n(corpus?.total)}, "positive": ${n(corpus?.positive)}, "negative": ${n(corpus?.negative)}, "undeterminable": ${n(corpus?.undeterminable)}, "enriched": ${n(corpus?.enriched)} },\n  "...": "..."\n}`,
      },
    ];
  });

  /** ListRecords page size and the OAI budget, as observatory-ws's oai.service.ts and
   *  configuration.ts set them -- the harvest time below is worked out from the live positive count
   *  rather than stated, so it follows the corpus as it grows. */
  private static readonly OAI_PAGE = 200;
  private static readonly OAI_PER_MINUTE = 120;

  private readonly harvestTime = computed(() => {
    const positive = this.stats()?.corpus.positive;
    if (positive === undefined) return 'a matter of minutes';
    const minutes = Math.ceil(positive / DownloadApi.OAI_PAGE / DownloadApi.OAI_PER_MINUTE);
    return `about ${minutes} minutes`;
  });

  readonly limits = computed<Limit[]>(() => [
    {
      icon: 'icon-signal',
      title: 'Rate limit',
      value: '1,200 requests a minute per IP',
      detail:
        'Counted per client IP over a rolling minute, across every endpoint except export, OAI-PMH and MCP, which have their own. Requests over the limit get HTTP 429. Health checks are not counted.',
    },
    {
      icon: 'icon-download',
      title: 'Export budget',
      value: '60 requests a minute per IP',
      detail:
        '/api/export has its own limit, because one request returns up to 1,000 records. That allows 60,000 records a minute, but your bandwidth will usually run out first. A record averages about 4.5 KB, so the whole corpus is roughly 4 GB and takes hours to download. Filter it if you do not need all of it.',
    },
    {
      icon: 'icon-sitemap',
      title: 'OAI-PMH budget',
      value: '120 requests a minute per IP',
      detail:
        `/api/oai has its own limit, because a harvest is a long run of requests one after another. A ListRecords page holds 200 records, so harvesting every AI/ML methods paper takes ${this.harvestTime()} at the full rate.`,
    },
    {
      icon: 'icon-ban',
      title: 'Result window (search only)',
      value: '10,000 records',
      detail:
        'On /api/records, asking for a page beyond the first 10,000 results returns HTTP 400. The database cannot sort further than that at this size. To go further, use /api/export, which has no window.',
    },
    {
      icon: 'icon-hourglass-half',
      title: 'Query budget',
      value: '5, 20 or 30 seconds',
      detail:
        'A query with filters only may run for 5 seconds, a free-text query (q=) for 20 seconds, and one export chunk for 30 seconds.',
    },
    {
      icon: 'icon-comments',
      title: 'MCP budget',
      value: '120 requests a minute per IP',
      detail:
        '/api/mcp has its own limit. Each tool call is one request, and a search returns at most 25 papers.',
    },
    {
      icon: 'icon-exclamation-triangle',
      title: 'Database outage',
      value: 'HTTP 503',
      detail:
        'If the database is unreachable, or the service is too busy to take another request, data endpoints return HTTP 503. Wait a few seconds and retry, backing off each time.',
    },
  ]);
}
