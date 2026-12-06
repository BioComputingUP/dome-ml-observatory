import 'reflect-metadata';
import { NotFoundException, INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mongo } from 'mongoose';
import { IpThrottlerGuard } from '../common/ip-throttler.guard';
import { RecordsService } from '../records/records.service';
import type { RawSearchParams } from '../records/records.query';
import { StatsService } from '../stats/stats.service';
import { FacetsService } from '../facets/facets.service';
import { JournalsService } from '../journals/journals.service';
import { InsightsService } from '../insights/insights.service';
import { buildMcpServer, McpDeps, MCP_MAX_PAGE_SIZE, summariseRecord } from './mcp-server';
import { McpController } from './mcp.controller';

const ORIGIN = 'https://observatory.example';
const PID = 'af9975f5-824c-5285-9c0d-5a736a7e9ecb';

const RECORD = {
  _id: PID,
  identifiers: { pmid: '31602685', pmcid: 'PMC7079254', doi: '10.1002/prot.25834' },
  publication_metadata: {
    title: 'Protein structure prediction using multiple deep neural networks',
    abstract: 'word '.repeat(300).trim(),
    authors: 'Senior AW, Evans R',
    year: 2019,
    journal: 'Proteins',
    citation_count: 204,
  },
  source: { access: { open_access: true, license: 'cc by-nc-nd', fulltext_available: true } },
  content_filters: {
    domain_tier1: 'Computational biology',
    learning_paradigm: ['supervised'],
    model_family: ['deep learning'],
    model_type: ['neural network'],
    model_use: ['trained in this study'],
  },
  llm_classification: {
    classification: 'positive',
    rationale: 'Applies deep neural networks.',
    model_id: 'deepseek-v4-flash',
    batch_id: 'internal-batch',
    ruleset_sha256: 'bd9d',
    timestamp: '2026-08-27T23:56:02Z',
  },
  data_links: { link_count: 1 },
};

function fakes() {
  const records = {
    search: jest.fn().mockResolvedValue({
      items: [RECORD],
      total: 1,
      totalRelation: 'eq',
      page: 1,
      pageSize: 10,
      search: { matched: 'word', expansions: [] },
    }),
    findByPid: jest.fn().mockImplementation((pid: string) => {
      if (pid === PID) return Promise.resolve(RECORD);
      return Promise.reject(new NotFoundException(`No record with id ${pid}`));
    }),
  };
  const stats = { getStats: jest.fn().mockResolvedValue({ corpus: { total: 10 } }) };
  const facets = { search: jest.fn().mockReturnValue(['Proteins']) };
  const journals = {
    list: jest.fn().mockResolvedValue({ total: 1, rows: [{ journal: 'Proteins' }] }),
    detail: jest.fn().mockResolvedValue({ journal: 'Proteins', positive: 5 }),
  };
  const insights = {
    journalProfile: jest.fn().mockRejectedValue(new NotFoundException('none')),
    resourceDetail: jest.fn().mockResolvedValue({ resource: 'pdb' }),
  };
  return { records, stats, facets, journals, insights };
}

async function connect(f: ReturnType<typeof fakes>): Promise<Client> {
  const deps = { ...f, publicOrigin: ORIGIN, version: 'test' } as unknown as McpDeps;
  const server = buildMcpServer(deps);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'spec', version: '0' });
  await client.connect(clientSide);
  return client;
}

type Body = Record<string, unknown> & {
  total?: number;
  url?: string;
  items?: Record<string, unknown>[];
  llm_classification?: unknown;
};

function bodyOf(result: unknown): Body {
  return JSON.parse(textOf(result)) as Body;
}

function textOf(result: unknown): string {
  const content = (result as { content: { type: string; text: string }[] }).content;
  return content[0].text;
}

describe('MCP tools', () => {
  it('lists the read-only tools, each marked read-only', async () => {
    const client = await connect(fakes());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'corpus_stats',
      'data_resource',
      'facet_values',
      'get_paper',
      'journal_detail',
      'list_journals',
      'search_papers',
    ]);
    for (const tool of tools) expect(tool.annotations?.readOnlyHint).toBe(true);
  });

  it('maps search arguments onto the same parameters the website sends', async () => {
    const f = fakes();
    const client = await connect(f);
    const result = await client.callTool({
      name: 'search_papers',
      arguments: {
        query: 'protein',
        classification: ['positive', 'negative'],
        year_from: 2020,
        journal: ['Proteins'],
        model_family: ['deep learning'],
        open_access: true,
        page_size: 5,
      },
    });
    expect(f.records.search).toHaveBeenCalledWith(
      expect.objectContaining({
        q: 'protein',
        class: 'positive,negative',
        year: '2020-',
        jrnl: ['Proteins'],
        fam: ['deep learning'],
        oa: 'true',
        pageSize: '5',
      }),
    );
    const body = bodyOf(result);
    expect(body.total).toBe(1);
    expect(body.items?.[0].url).toBe(`${ORIGIN}/record/${PID}`);
  });

  it('leaves classification unset so the positive default applies, and [] clears it', async () => {
    const f = fakes();
    const client = await connect(f);
    await client.callTool({ name: 'search_papers', arguments: {} });
    expect((f.records.search.mock.calls[0] as [RawSearchParams])[0].class).toBeUndefined();
    await client.callTool({ name: 'search_papers', arguments: { classification: [] } });
    expect((f.records.search.mock.calls[1] as [RawSearchParams])[0].class).toBe('');
  });

  it('refuses a page larger than the agent limit', async () => {
    const client = await connect(fakes());
    const result = await client.callTool({
      name: 'search_papers',
      arguments: { page_size: MCP_MAX_PAGE_SIZE + 1 },
    });
    expect(result.isError).toBe(true);
  });

  it('returns a paper, with production details reduced to the model and its reason', async () => {
    const client = await connect(fakes());
    const body = bodyOf(await client.callTool({ name: 'get_paper', arguments: { id: PID } }));
    expect(body.url).toBe(`${ORIGIN}/record/${PID}`);
    expect(body.llm_classification).toEqual({
      classification: 'positive',
      rationale: 'Applies deep neural networks.',
      model_id: 'deepseek-v4-flash',
      timestamp: '2026-08-27T23:56:02Z',
    });
  });

  it('reports an unknown paper as a tool error the agent can read', async () => {
    const client = await connect(fakes());
    const result = await client.callTool({
      name: 'get_paper',
      arguments: { id: '00000000-0000-5000-8000-000000000000' },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/No record with id/);
  });

  it('reports a database failure as a retryable tool error', async () => {
    const f = fakes();
    f.stats.getStats.mockRejectedValue(new mongo.MongoError('operation exceeded time limit'));
    const client = await connect(f);
    const result = await client.callTool({ name: 'corpus_stats', arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/Retry shortly/);
  });

  it('maps rank_by share onto the journal density sort', async () => {
    const f = fakes();
    const client = await connect(f);
    await client.callTool({ name: 'list_journals', arguments: { rank_by: 'share', limit: 10 } });
    expect(f.journals.list).toHaveBeenCalledWith(undefined, 'density', 10, expect.any(Number));
  });

  it('returns journal detail even when the journal has no model profile', async () => {
    const client = await connect(fakes());
    const result = await client.callTool({
      name: 'journal_detail',
      arguments: { journal: 'Proteins' },
    });
    expect(result.isError).toBeFalsy();
    expect(bodyOf(result)).toMatchObject({ journal: 'Proteins', models: null });
  });

  it('cuts the abstract preview at a word boundary', () => {
    const summary = summariseRecord(RECORD, ORIGIN);
    const abstract = summary.abstract as string;
    expect(abstract.length).toBeLessThanOrEqual(601);
    expect(abstract.endsWith('word…')).toBe(true);
  });
});

describe('MCP over HTTP', () => {
  let app: INestApplication;
  let base: string;
  const ACCEPT = 'application/json, text/event-stream';

  beforeAll(async () => {
    const f = fakes();
    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot([
          { name: 'default', ttl: 60_000, limit: 1000 },
          { name: 'export', ttl: 60_000, limit: 1000 },
          { name: 'oai', ttl: 60_000, limit: 1000 },
          { name: 'mcp', ttl: 60_000, limit: 4 },
        ]),
      ],
      controllers: [McpController],
      providers: [
        { provide: APP_GUARD, useClass: IpThrottlerGuard },
        { provide: RecordsService, useValue: f.records },
        { provide: StatsService, useValue: f.stats },
        { provide: FacetsService, useValue: f.facets },
        { provide: JournalsService, useValue: f.journals },
        { provide: InsightsService, useValue: f.insights },
        { provide: ConfigService, useValue: { get: () => ORIGIN } },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/api/mcp`;
  });

  afterAll(async () => {
    await app.close();
  });

  const post = (body: unknown) =>
    fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: ACCEPT },
      body: JSON.stringify(body),
    });

  it('answers initialize and tools/list with plain JSON and no session', async () => {
    const init = await post({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'spec', version: '0' },
      },
    });
    expect(init.status).toBe(200);
    expect(init.headers.get('content-type')).toMatch(/application\/json/);
    expect(init.headers.get('mcp-session-id')).toBeNull();
    const initBody = (await init.json()) as { result: { serverInfo: { name: string } } };
    expect(initBody.result.serverInfo.name).toBe('dome-observatory');

    const listed = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const listBody = (await listed.json()) as { result: { tools: unknown[] } };
    expect(listBody.result.tools).toHaveLength(7);
  });

  it('refuses GET with 405', async () => {
    const res = await fetch(base, { headers: { accept: ACCEPT } });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });

  it('applies its own rate limit', async () => {
    // Three requests were spent above (initialize, tools/list, the GET); the limit is 4.
    const third = await post({ jsonrpc: '2.0', id: 3, method: 'ping' });
    expect(third.status).toBe(200);
    const fourth = await post({ jsonrpc: '2.0', id: 4, method: 'ping' });
    expect(fourth.status).toBe(429);
  });
});
