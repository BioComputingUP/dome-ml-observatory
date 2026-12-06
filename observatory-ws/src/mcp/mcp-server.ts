import { HttpException } from '@nestjs/common';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { MongooseError, mongo } from 'mongoose';
import { z } from 'zod';
import type { RecordsService } from '../records/records.service';
import type { RawSearchParams } from '../records/records.query';
import type { RecordDocument } from '../records/schemas/record.schema';
import type { StatsService } from '../stats/stats.service';
import type { FacetsService } from '../facets/facets.service';
import { ALLOWED_FACET_FIELDS } from '../facets/facets.service';
import type { JournalsService } from '../journals/journals.service';
import { DEFAULT_MIN_SCREENED } from '../journals/journals.service';
import type { InsightsService } from '../insights/insights.service';

/** What the tools read from. Each is the same singleton the REST controllers use, so a tool call
 *  shares their caches and their per-query time limits. */
export interface McpDeps {
  records: RecordsService;
  stats: StatsService;
  facets: FacetsService;
  journals: JournalsService;
  insights: InsightsService;
  publicOrigin: string;
  version: string;
}

/** An agent gets fewer, smaller pages than the website: one page of 25 summaries is about 25 KB. */
export const MCP_MAX_PAGE_SIZE = 25;
const ABSTRACT_PREVIEW = 600;

const INSTRUCTIONS =
  'DOME Observatory indexes life-sciences papers from Europe PMC and marks which ones are AI/ML ' +
  'methods papers. Those papers also carry model details (learning paradigm, model family, model ' +
  'type, model use, research domain) and links to the data they used. A language model assigned ' +
  'both, checked against expert annotation as a method; no single record was reviewed by hand. ' +
  'Search returns AI/ML methods papers unless `classification` says otherwise. corpus_stats ' +
  'lists the values of the domain, paradigm, model family, model use and data resource filters. Every result carries its page URL on ' +
  'observatory.dome-ml.org; cite that, or the DOI.';

type Json = Record<string, unknown>;

function asText(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}

function asError(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

/** Turns what a service throws into a tool error the agent can act on, rather than a JSON-RPC
 *  failure that would end its turn. Anything unexpected is rethrown. */
function toToolError(err: unknown): CallToolResult {
  if (err instanceof HttpException) {
    const body = err.getResponse();
    const detail = typeof body === 'string' ? body : (body as { message?: unknown }).message;
    const message = Array.isArray(detail) ? detail.join('; ') : detail;
    return asError(typeof message === 'string' ? message : err.message);
  }
  if (err instanceof MongooseError || err instanceof mongo.MongoError) {
    return asError(
      'The database is unavailable or the query took too long. Retry shortly, or narrow it.',
    );
  }
  throw err;
}

async function run(fn: () => unknown): Promise<CallToolResult> {
  try {
    return asText(await fn());
  } catch (err) {
    return toToolError(err);
  }
}

function previewText(text: string | undefined, max: number): string | undefined {
  if (!text) return text;
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${cut.slice(0, space > max * 0.6 ? space : max)}…`;
}

function pick(obj: unknown, key: string): unknown {
  return obj && typeof obj === 'object' ? (obj as Json)[key] : undefined;
}

/** One search hit, small enough that a page of them fits an agent's context. */
export function summariseRecord(doc: RecordDocument, origin: string): Json {
  const d = doc as unknown as Json;
  const meta = (d.publication_metadata ?? {}) as Json;
  const ids = (d.identifiers ?? {}) as Json;
  const filters = (d.content_filters ?? {}) as Json;
  const access = pick(d.source, 'access') as Json | undefined;
  return {
    id: d._id,
    url: `${origin}/record/${String(d._id)}`,
    title: meta.title,
    authors: meta.authors,
    year: meta.year,
    journal: meta.journal ?? meta.preprint_server ?? null,
    doi: ids.doi || null,
    pmid: ids.pmid || null,
    pmcid: ids.pmcid || null,
    classification: pick(d.llm_classification, 'classification') ?? null,
    open_access: access?.open_access ?? null,
    license: access?.license || null,
    citation_count: meta.citation_count ?? null,
    domain: filters.domain_tier1 ?? null,
    learning_paradigm: filters.learning_paradigm ?? [],
    model_family: filters.model_family ?? [],
    model_type: filters.model_type ?? [],
    model_use: filters.model_use ?? [],
    data_link_count: pick(d.data_links, 'link_count') ?? 0,
    abstract: previewText(meta.abstract as string | undefined, ABSTRACT_PREVIEW),
  };
}

/** The whole record, minus fields that only describe how it was produced. */
export function fullRecord(doc: RecordDocument, origin: string): Json {
  const d = { ...(doc as unknown as Json) };
  for (const key of ['llm_classification', 'llm_enrichment'] as const) {
    const block = d[key] as Json | undefined;
    if (!block) continue;
    d[key] = {
      classification: block.classification,
      rationale: block.rationale,
      model_id: block.model_id,
      timestamp: block.timestamp,
    };
  }
  return { url: `${origin}/record/${String(d._id)}`, ...d };
}

const list = z.array(z.string()).optional();

export function buildMcpServer(deps: McpDeps): McpServer {
  const server = new McpServer(
    { name: 'dome-observatory', title: 'DOME Observatory', version: deps.version },
    { instructions: INSTRUCTIONS },
  );
  const readOnly = { readOnlyHint: true, openWorldHint: false } as const;

  server.registerTool(
    'search_papers',
    {
      title: 'Search papers',
      description:
        'Search the corpus by free text and filters. Free text matches title, abstract, authors ' +
        'and keywords; a DOI, PMID or PMCID finds that paper. Returns one page of summaries and ' +
        'the total number of matches.',
      inputSchema: {
        query: z.string().optional().describe('Free text, or a DOI / PMID / PMCID.'),
        classification: z
          .array(z.enum(['positive', 'negative', 'undeterminable']))
          .optional()
          .describe('Defaults to ["positive"], the AI/ML methods papers. [] means every paper.'),
        year_from: z.number().int().optional(),
        year_to: z.number().int().optional(),
        journal: list.describe('Exact journal names. list_journals gives the spelling.'),
        domain: list.describe(
          'Research domain, level 1 (EDAM topic), e.g. "Computational biology".',
        ),
        learning_paradigm: list.describe(
          '"supervised", "unsupervised", "self-supervised", "semi-supervised" or "reinforcement".',
        ),
        model_family: list.describe(
          'e.g. "deep learning", "ensemble learning", "large language model".',
        ),
        model_type: list.describe(
          'e.g. "random forest", "transformer", "convolutional neural network".',
        ),
        model_use: list.describe(
          '"trained in this study", "pretrained, applied as-is", "fine-tuned or adapted" or ' +
            '"prompted (zero/few-shot)".',
        ),
        data_resource: list.describe('Data resource slug, e.g. "pdb", "geo".'),
        open_access: z.boolean().optional(),
        full_text: z.boolean().optional().describe('Only papers with full text in Europe PMC.'),
        sort: z
          .enum(['relevance', 'year_desc', 'year_asc', 'citations_desc', 'citations_asc'])
          .optional(),
        page: z.number().int().min(1).optional(),
        page_size: z.number().int().min(1).max(MCP_MAX_PAGE_SIZE).optional(),
      },
      annotations: readOnly,
    },
    (args) =>
      run(async () => {
        const raw: RawSearchParams = {
          q: args.query,
          class: args.classification === undefined ? undefined : args.classification.join(','),
          year:
            args.year_from !== undefined || args.year_to !== undefined
              ? `${args.year_from ?? ''}-${args.year_to ?? ''}`
              : undefined,
          jrnl: args.journal,
          d1: args.domain,
          para: args.learning_paradigm,
          fam: args.model_family,
          mt: args.model_type,
          use: args.model_use,
          dl: args.data_resource,
          oa: args.open_access === undefined ? undefined : String(args.open_access),
          ft: args.full_text === undefined ? undefined : String(args.full_text),
          sort: args.sort,
          page: args.page === undefined ? undefined : String(args.page),
          pageSize: String(Math.min(args.page_size ?? 10, MCP_MAX_PAGE_SIZE)),
        };
        const result = await deps.records.search(raw);
        return {
          total: result.total,
          total_is_lower_bound: result.totalRelation === 'gte',
          page: result.page,
          page_size: result.pageSize,
          timed_out: result.timedOut ?? false,
          matched: result.search?.matched,
          expansions: result.search?.expansions,
          items: result.items.map((doc) => summariseRecord(doc, deps.publicOrigin)),
        };
      }),
  );

  server.registerTool(
    'get_paper',
    {
      title: 'Get a paper',
      description:
        'Everything held about one paper: bibliographic details, abstract, classification and ' +
        'its reason, model details, data links and identifiers.',
      inputSchema: { id: z.string().describe('The paper id (a UUID) from search_papers.') },
      annotations: readOnly,
    },
    ({ id }) =>
      run(async () => fullRecord(await deps.records.findByPid(id.trim()), deps.publicOrigin)),
  );

  server.registerTool(
    'corpus_stats',
    {
      title: 'Corpus statistics',
      description:
        'Corpus totals and the count of AI/ML methods papers for every value of each filter ' +
        '(domain, learning paradigm, model family, model use, licence, publication type, data ' +
        'resource). Use it to learn the allowed filter values.',
      inputSchema: {},
      annotations: readOnly,
    },
    () => run(() => deps.stats.getStats()),
  );

  server.registerTool(
    'facet_values',
    {
      title: 'Look up filter values',
      description: `Values of a large open filter that match a prefix or word. Fields: ${ALLOWED_FACET_FIELDS.join(', ')}.`,
      inputSchema: {
        field: z.enum(ALLOWED_FACET_FIELDS as [string, ...string[]]),
        query: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: readOnly,
    },
    ({ field, query, limit }) => run(() => deps.facets.search(field, query, limit ?? 20)),
  );

  server.registerTool(
    'list_journals',
    {
      title: 'List journals',
      description:
        'Journals ranked by number of AI/ML methods papers ("count") or by the share of their ' +
        'screened papers that are AI/ML methods papers ("share").',
      inputSchema: {
        query: z.string().optional().describe('Part of a journal name.'),
        rank_by: z.enum(['count', 'share']).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        min_screened: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            `For "share": skip journals with fewer screened papers. Default ${DEFAULT_MIN_SCREENED}.`,
          ),
      },
      annotations: readOnly,
    },
    ({ query, rank_by, limit, min_screened }) =>
      run(() =>
        deps.journals.list(
          query,
          rank_by === 'share' ? 'density' : 'count',
          limit ?? 25,
          min_screened ?? DEFAULT_MIN_SCREENED,
        ),
      ),
  );

  server.registerTool(
    'journal_detail',
    {
      title: 'Journal detail',
      description:
        'One journal: its totals, its AI/ML methods papers per year since 2000, its rank, and the ' +
        'model families, paradigms and uses its papers report.',
      inputSchema: { journal: z.string().describe('The exact journal name.') },
      annotations: readOnly,
    },
    ({ journal }) =>
      run(async () => {
        const detail = await deps.journals.detail(journal);
        let models: unknown = null;
        try {
          models = await deps.insights.journalProfile(journal);
        } catch (err) {
          if (!(err instanceof HttpException)) throw err;
        }
        return { ...detail, models };
      }),
  );

  server.registerTool(
    'data_resource',
    {
      title: 'Data resource',
      description:
        'One data resource (for example "pdb", "geo", "uniprot"): how many AI/ML methods papers ' +
        'link it, by year, and which model families those papers use.',
      inputSchema: { resource: z.string().describe('The resource slug.') },
      annotations: readOnly,
    },
    ({ resource }) => run(() => deps.insights.resourceDetail(resource.trim().toLowerCase())),
  );

  return server;
}
