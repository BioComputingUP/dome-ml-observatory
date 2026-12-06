import { mongo } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { RecordsService } from './records.service';
import { CountService } from './count.service';
import { TermFrequencyService } from './term-frequency.service';
import { AppConfig } from '../config/configuration';
import { PUBLIC_RECORD_PROJECTION, RecordDocument } from './schemas/record.schema';

/** Fluent Mongoose Query stub -- every chain method returns itself except `exec`, which is a
 *  plain jest.fn() so tests can configure resolve/reject behaviour directly (never an
 *  `async () => {}` body with no `await` inside it, which trips @typescript-eslint/require-await).
 *  Mirrors count.service.spec.ts's fakeModel pattern. */
function fakeQuery(exec: jest.Mock<Promise<unknown>, []>) {
  const q: Record<string, jest.Mock> = {};
  for (const method of ['sort', 'skip', 'limit', 'lean']) {
    q[method] = jest.fn().mockReturnValue(q);
  }
  q.maxTimeMS = jest.fn().mockReturnValue(q);
  q.exec = exec;
  return q;
}

/** Fluent Aggregate stub: `.option()` chains, `.exec()` resolves. Only the index paths use it. */
function fakeAggregate(exec: jest.Mock<Promise<unknown>, []>) {
  const a: Record<string, jest.Mock> = {};
  a.option = jest.fn().mockReturnValue(a);
  a.exec = exec;
  return a;
}

function fakeModel(opts: {
  findExec: jest.Mock<Promise<unknown>, []>;
  aggregateExec?: jest.Mock<Promise<unknown>, []>;
  indexes?: { name: string }[];
}) {
  const aggregateExec = opts.aggregateExec ?? jest.fn<Promise<unknown>, []>().mockResolvedValue([]);
  return {
    find: jest.fn(() => fakeQuery(opts.findExec)),
    findById: jest.fn(() => fakeQuery(opts.findExec)),
    aggregate: jest.fn(() => fakeAggregate(aggregateExec)),
    listIndexes: jest.fn().mockResolvedValue(opts.indexes ?? []),
  };
}

/** `mongo.maxTimeMs` (5000) for filter-only searches, `mongo.searchMaxTimeMs` (20000) for a
 *  free-text one -- see configuration.ts. Distinguishing the two in the fake config lets tests
 *  confirm fetchPage actually selects the right budget rather than always using one. */
function fakeConfig() {
  return {
    get: jest.fn((key: string) => (key === 'mongo.searchMaxTimeMs' ? 20_000 : 5_000)),
  } as unknown as ConfigService<AppConfig, true>;
}

function fakeCountService(
  result: { total: number; totalRelation: 'eq' | 'gte' } = { total: 1, totalRelation: 'eq' },
) {
  return {
    count: jest.fn().mockResolvedValue(result),
    countExact: jest.fn().mockResolvedValue(result.total),
    remember: jest.fn(),
    peek: jest.fn().mockReturnValue(undefined),
  } as unknown as CountService;
}

/** Word frequencies as TermFrequencyService would answer them; only the index paths consult it. */
function fakeTermFrequency(table: Record<string, number> = { dome: 66, cell: 44_261 }) {
  return {
    lookup: jest.fn().mockResolvedValue(new Map(Object.entries(table))),
  } as unknown as TermFrequencyService;
}

const SOME_DOCS = [{ _id: 'a' }, { _id: 'b' }] as unknown as RecordDocument[];

describe('RecordsService.search / fetchPage', () => {
  it('returns the fetched page and count on a normal search', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue(SOME_DOCS);
    const model = fakeModel({ findExec });
    const service = new RecordsService(
      model as never,
      fakeCountService({ total: 2, totalRelation: 'eq' }),
      fakeConfig(),
      fakeTermFrequency(),
    );

    const result = await service.search({});

    expect(result.items).toBe(SOME_DOCS);
    expect(result.total).toBe(2);
    expect(result.timedOut).toBeUndefined();
  });

  it('uses the larger searchMaxTimeMs budget when q is present, not the filter-only maxTimeMs', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue([]);
    const model = fakeModel({ findExec });
    const service = new RecordsService(
      model as never,
      fakeCountService(),
      fakeConfig(),
      fakeTermFrequency(),
    );

    await service.search({ q: 'random forest sepsis' });

    // What is left of the 20s when the query is issued: the budget is the request's, not the
    // query's, so it is a little under the full figure and never the filter-only 5s.
    const firstQuery = model.find.mock.results[0].value as { maxTimeMS: jest.Mock };
    const given = (firstQuery.maxTimeMS.mock.calls as number[][])[0][0];
    expect(given).toBeGreaterThan(19_000);
    expect(given).toBeLessThanOrEqual(20_000);
  });

  it('uses the ordinary maxTimeMs budget when q is absent', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue([]);
    const model = fakeModel({ findExec });
    const service = new RecordsService(
      model as never,
      fakeCountService(),
      fakeConfig(),
      fakeTermFrequency(),
    );

    await service.search({});

    const firstQuery = model.find.mock.results[0].value as { maxTimeMS: jest.Mock };
    const given = (firstQuery.maxTimeMS.mock.calls as number[][])[0][0];
    expect(given).toBeGreaterThan(4_000);
    expect(given).toBeLessThanOrEqual(5_000);
  });

  it('degrades to an empty page with timedOut:true on a server-side maxTimeMS expiry, without throwing', async () => {
    // Reproduces the exact live failure this fix targets: a free-text query with no matching
    // literal phrase used to force a full-collection scan that blew maxTimeMS -- a
    // mongo.MongoServerError code 50 / codeName 'MaxTimeMSExpired', thrown on a perfectly healthy,
    // connected the MongoDB server. That must degrade the search, not fail it and not report a false outage.
    const timeoutErr = new mongo.MongoServerError({
      message: 'operation exceeded time limit',
      code: 50,
      codeName: 'MaxTimeMSExpired',
    });
    const findExec = jest.fn<Promise<unknown>, []>().mockRejectedValue(timeoutErr);
    const model = fakeModel({ findExec });
    const service = new RecordsService(
      model as never,
      fakeCountService({ total: 10_000, totalRelation: 'gte' }),
      fakeConfig(),
      fakeTermFrequency(),
    );

    const result = await service.search({ q: 'random forest sepsis' });

    expect(result.items).toEqual([]);
    expect(result.timedOut).toBe(true);
    // The count is independent of the page fetch (CountService degrades on its own) and must not
    // be discarded just because the page fetch gave up -- see records.service.ts's header comment.
    expect(result.total).toBe(10_000);
  });

  it('lets a genuine connection-level failure propagate untouched, so MongoUnavailableFilter still reports a real outage as 503', async () => {
    // A disconnected/unreachable MongoDB server throws mongoose.MongooseError (a buffered-command timeout),
    // a completely different class from mongo.MongoServerError -- isSearchTimeout must not catch
    // this, or a real outage would be misreported as merely "your search was slow".
    const outageErr = new Error('MongooseError: buffering timed out after 10000ms');
    const findExec = jest.fn<Promise<unknown>, []>().mockRejectedValue(outageErr);
    const model = fakeModel({ findExec });
    const service = new RecordsService(
      model as never,
      fakeCountService(),
      fakeConfig(),
      fakeTermFrequency(),
    );

    await expect(service.search({ q: 'anything' })).rejects.toBe(outageErr);
  });

  it('does not catch a MongoServerError that is not a timeout (e.g. a genuine query error)', async () => {
    const otherErr = new mongo.MongoServerError({
      message: 'some other server error',
      code: 2,
      codeName: 'BadValue',
    });
    const findExec = jest.fn<Promise<unknown>, []>().mockRejectedValue(otherErr);
    const model = fakeModel({ findExec });
    const service = new RecordsService(
      model as never,
      fakeCountService(),
      fakeConfig(),
      fakeTermFrequency(),
    );

    await expect(service.search({ q: 'anything' })).rejects.toBe(otherErr);
  });
});

/**
 * The initials-first probe. These are the only tests that exercise an index path, so they force the
 * boot-time detection to find the text index rather than assuming its default.
 */
describe('RecordsService.search / author probe', () => {
  const withTextIndex = async (model: ReturnType<typeof fakeModel>, count: CountService) => {
    const service = new RecordsService(model as never, count, fakeConfig(), fakeTermFrequency());
    await service.onModuleInit();
    return service;
  };

  it('answers an initials-first query off the index when someone really is called that', async () => {
    const model = fakeModel({
      findExec: jest.fn<Promise<unknown>, []>().mockResolvedValue(SOME_DOCS),
      aggregateExec: jest
        .fn<Promise<unknown>, []>()
        .mockResolvedValue([{ _id: 'a' }, { _id: 'b' }]),
      indexes: [{ name: 'positives_text' }],
    });
    const service = await withTextIndex(model, fakeCountService({ total: 2, totalRelation: 'eq' }));

    const result = await service.search({ q: 'G Farrell' });

    expect(result.total).toBe(2);
    // One aggregation (the probe), and find() only to fetch the full documents for those ids --
    // never the slow regex scan this query used to take.
    expect(model.aggregate).toHaveBeenCalledTimes(1);
    const probe = JSON.stringify(model.aggregate.mock.calls[0][0]);
    expect(probe).toContain('$text');
    expect(probe).toContain('publication_metadata.authors');
  });

  it('falls straight through to the ordinary index path when nobody is called that', async () => {
    // "T cell" is the shape that makes this a probe rather than a phrase in the main query. Nobody
    // is called "cell T", so the probe returns zero and the search proceeds as for any word --
    // one wasted indexed round trip, then "cell" from the index.
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue(SOME_DOCS);
    const model = fakeModel({
      findExec,
      aggregateExec: jest
        .fn<Promise<unknown>, []>()
        .mockResolvedValueOnce([])
        .mockResolvedValue([
          { _id: 'a', score: 1 },
          { _id: 'b', score: 0.5 },
        ]),
      indexes: [{ name: 'positives_text' }],
    });
    const count = {
      count: jest
        .fn()
        .mockResolvedValueOnce({ total: 0, totalRelation: 'eq' })
        .mockResolvedValue({ total: 46_141, totalRelation: 'eq' }),
      remember: jest.fn(),
      peek: jest.fn().mockReturnValue(undefined),
    } as unknown as CountService;
    const service = await withTextIndex(model, count);

    const result = await service.search({ q: 'T cell', pageSize: '2' });

    // The probe's zero is discarded, not returned: the answer is the composite's.
    expect(result.total).toBe(46_141);
    expect(result.search?.matched).toBe('word');
    expect(model.aggregate).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(model.aggregate.mock.calls[1][0])).toContain('"$search":"cell"');
    expect(findExec).toHaveBeenCalled();
  });

  it('never probes with the classification filter cleared -- that is a 500, not a slow query', async () => {
    const model = fakeModel({
      findExec: jest.fn<Promise<unknown>, []>().mockResolvedValue([]),
      indexes: [{ name: 'positives_text' }],
    });
    const service = await withTextIndex(model, fakeCountService());

    await service.search({ q: 'G Farrell', class: '' });

    expect(model.aggregate).not.toHaveBeenCalled();
  });
});

describe('RecordsService.search / routing', () => {
  const withTextIndex = async (model: ReturnType<typeof fakeModel>, count: CountService) => {
    const service = new RecordsService(model as never, count, fakeConfig(), fakeTermFrequency());
    await service.onModuleInit();
    return service;
  };

  it('serves a lone word from the index, ranked, and says so', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue(SOME_DOCS);
    const model = fakeModel({
      findExec,
      aggregateExec: jest.fn<Promise<unknown>, []>().mockResolvedValue([
        { _id: 'b', score: 7, publication_metadata: { title: 'A dome of gold' } },
        { _id: 'a', score: 6, publication_metadata: { title: 'DOME Copilot' } },
      ]),
      indexes: [{ name: 'positives_text' }],
    });
    const service = await withTextIndex(
      model,
      fakeCountService({ total: 64, totalRelation: 'eq' }),
    );

    const result = await service.search({ q: 'dome', pageSize: '2' });

    expect(result.total).toBe(64);
    expect(result.search).toEqual({ matched: 'word', expansions: [] });
    expect(model.aggregate).toHaveBeenCalledTimes(1);
    const pipeline = JSON.stringify(model.aggregate.mock.calls[0][0]);
    expect(pipeline).toContain('"$search":"dome"');
    expect(pipeline).toContain('"$limit":200');
    // Ranked in process: the acronym title leads, so its id is fetched first.
    const fetch = JSON.stringify(model.find.mock.calls[model.find.mock.calls.length - 1][0]);
    expect(fetch).toContain('"$in":["a","b"]');
  });

  it('keeps a word-beginning search (dome*) on the scan path and says so', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue(SOME_DOCS);
    const model = fakeModel({ findExec, indexes: [{ name: 'positives_text' }] });
    const service = await withTextIndex(
      model,
      fakeCountService({ total: 1028, totalRelation: 'eq' }),
    );

    const result = await service.search({ q: 'dome*', pageSize: '2' });

    expect(model.aggregate).not.toHaveBeenCalled();
    expect(result.total).toBe(1028);
    expect(result.search?.matched).toBe('prefix');
  });

  it('retries on the scan path when the index knows none of the words, and says so', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue(SOME_DOCS);
    const model = fakeModel({
      findExec,
      aggregateExec: jest.fn<Promise<unknown>, []>().mockResolvedValue([]),
      indexes: [{ name: 'positives_text' }],
    });
    const count = {
      count: jest
        .fn()
        .mockResolvedValueOnce({ total: 0, totalRelation: 'eq' })
        .mockResolvedValue({ total: 3_000, totalRelation: 'eq' }),
      countExact: jest.fn().mockResolvedValue(3_000),
      remember: jest.fn(),
      peek: jest.fn().mockReturnValue(undefined),
    } as unknown as CountService;
    const service = await withTextIndex(model, count);

    const result = await service.search({ q: 'bioinform' });

    expect(result.total).toBe(3_000);
    expect(result.search?.matched).toBe('prefix');
  });

  it('gives a free-text count the free-text budget, and a filter-only count none', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue([]);
    const model = fakeModel({ findExec });
    const count = fakeCountService();
    const service = new RecordsService(model as never, count, fakeConfig(), fakeTermFrequency());

    await service.search({ q: 'random forest' });
    await service.search({ oa: 'true' });

    const calls = (count.count as jest.Mock).mock.calls as unknown[][];
    expect(calls[0][2]).toBe(20_000);
    expect(calls[1][2]).toBeUndefined();
  });

  it('looks a pasted DOI up directly, before any search', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue(SOME_DOCS);
    const model = fakeModel({ findExec, indexes: [{ name: 'positives_text' }] });
    const count = { count: jest.fn() };
    const service = await withTextIndex(model, count as unknown as CountService);

    const result = await service.search({ q: 'https://doi.org/10.1016/j.synbio.2026.06.002' });

    expect(result.search?.matched).toBe('identifier');
    expect(result.total).toBe(2);
    expect(result.items).toEqual(SOME_DOCS);
    expect(JSON.stringify(model.find.mock.calls[0][0])).toContain('identifiers.doi');
    expect(count.count).not.toHaveBeenCalled();
    expect(model.aggregate).not.toHaveBeenCalled();
  });

  it('searches normally when an identifier-shaped query matches no record', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue([]);
    const model = fakeModel({ findExec });
    const service = new RecordsService(
      model as never,
      fakeCountService({ total: 0, totalRelation: 'eq' }),
      fakeConfig(),
      fakeTermFrequency(),
    );

    const result = await service.search({ q: '123456789' });

    expect(result.search?.matched).toBe('prefix');
    expect(model.find.mock.calls.length).toBeGreaterThan(1);
  });
});

/**
 * The 2026-12-06 repair. Three faults met in one screen: "No results", "these results have words
 * that begin with it" and "This search took too long", for a name the corpus holds. Each test here
 * is one of the ways a search could spend its whole budget, or more, to say something untrue.
 */
describe('RecordsService.search / zero results and the time budget', () => {
  const timeLimit = () =>
    new mongo.MongoServerError({
      message: 'operation exceeded time limit',
      code: 50,
      codeName: 'MaxTimeMSExpired',
    });
  const withTextIndex = async (model: ReturnType<typeof fakeModel>, count: CountService) => {
    const service = new RecordsService(model as never, count, fakeConfig(), fakeTermFrequency());
    await service.onModuleInit();
    return service;
  };
  const counts = (count: jest.Mock, countExact: jest.Mock) =>
    ({
      count,
      countExact,
      remember: jest.fn(),
      peek: jest.fn().mockReturnValue(undefined),
    }) as unknown as CountService;
  const zero = { total: 0, totalRelation: 'eq' as const };

  it('answers zero at once when a filter empties a search whose words the index knows', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue([]);
    const model = fakeModel({ findExec, indexes: [{ name: 'positives_text' }] });
    // The filtered search finds nothing; the same words without the filter find 64.
    const count = counts(jest.fn().mockResolvedValue(zero), jest.fn().mockResolvedValue(64));
    const service = await withTextIndex(model, count);

    const result = await service.search({ q: 'dome', fam: 'physics-informed machine learning' });

    expect(result).toMatchObject({ items: [], total: 0, totalRelation: 'eq' });
    expect(result.timedOut).toBeUndefined();
    expect(result.search?.matched).toBe('word');
    // No scan: every find() here would have been one.
    expect(model.find).not.toHaveBeenCalled();
  });

  it('proves an empty word-beginning scan with one count, and fetches no page', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue([]);
    const model = fakeModel({ findExec, indexes: [{ name: 'positives_text' }] });
    const count = counts(jest.fn().mockResolvedValue(zero), jest.fn().mockResolvedValue(0));
    const service = await withTextIndex(model, count);

    const result = await service.search({ q: 'zzqxv' });

    expect(result).toMatchObject({ items: [], total: 0, totalRelation: 'eq' });
    expect(result.timedOut).toBeUndefined();
    expect((count as unknown as { countExact: jest.Mock }).countExact).toHaveBeenCalledTimes(1);
    expect(model.find).not.toHaveBeenCalled();
  });

  it('says it ran out of time, not "no results", when that count cannot finish', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue([]);
    const model = fakeModel({ findExec, indexes: [{ name: 'positives_text' }] });
    const count = counts(jest.fn().mockResolvedValue(zero), jest.fn().mockResolvedValue(undefined));
    const service = await withTextIndex(model, count);

    const result = await service.search({ q: 'zzqxv' });

    expect(result.timedOut).toBe(true);
    expect(result.totalRelation).toBe('gte'); // "at least none": the total is not known
    expect(model.find).not.toHaveBeenCalled();
  });

  it('reads a small word-beginning result in one unsorted pass, promoted tier first', async () => {
    const findExec = jest
      .fn<Promise<unknown>, []>()
      .mockResolvedValueOnce([{ _id: 'c' }, { _id: 'a' }, { _id: 'b' }]) // every match
      .mockResolvedValueOnce([{ _id: 'b', publication_metadata: { title: 'Bioinformatics' } }])
      .mockResolvedValue([{ _id: 'a' }, { _id: 'b' }, { _id: 'c' }]); // the documents
    const model = fakeModel({ findExec, indexes: [{ name: 'positives_text' }] });
    const count = counts(jest.fn().mockResolvedValue(zero), jest.fn().mockResolvedValue(3));
    const service = await withTextIndex(model, count);

    const result = await service.search({ q: 'bioinform' });

    expect(result.total).toBe(3);
    expect(result.search?.matched).toBe('prefix');
    expect(result.items.map((doc) => doc._id)).toEqual(['b', 'a', 'c']);
    // Neither read sorts at the database: a sort by _id is what walked the whole collection.
    for (const query of model.find.mock.results.slice(0, 2)) {
      expect((query.value as { sort: jest.Mock }).sort).not.toHaveBeenCalled();
    }
  });

  it('does not scan after an indexed search that ran out of time', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue([]);
    const model = fakeModel({
      findExec,
      aggregateExec: jest.fn<Promise<unknown>, []>().mockRejectedValue(timeLimit()),
      indexes: [{ name: 'positives_text' }],
    });
    const count = counts(
      jest.fn().mockResolvedValue({ total: 500, totalRelation: 'eq' }),
      jest.fn(),
    );
    const service = await withTextIndex(model, count);

    const result = await service.search({ q: 'dome' });

    expect(result.timedOut).toBe(true);
    expect(result.total).toBe(500);
    expect(result.search?.matched).toBe('word');
    expect(model.find).not.toHaveBeenCalled();
  });

  it('gives each query what is left of the budget, not the whole of it again', async () => {
    let now = 1_700_000_000_000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      // The promoted tier takes 15 of the 20 seconds.
      const findExec = jest.fn<Promise<unknown>, []>().mockImplementation(() => {
        now += 15_000;
        return Promise.resolve([]);
      });
      const model = fakeModel({ findExec });
      const service = new RecordsService(
        model as never,
        fakeCountService({ total: 10_000, totalRelation: 'gte' }),
        fakeConfig(),
        fakeTermFrequency(),
      );

      await service.search({ q: 'dome*' });

      const given = model.find.mock.results.map(
        (query) =>
          ((query.value as { maxTimeMS: jest.Mock }).maxTimeMS.mock.calls as number[][])[0][0],
      );
      expect(given).toEqual([20_000, 5_000]);
    } finally {
      clock.mockRestore();
    }
  });

  it('finds a name written with middle initials by asking for the author, after the words find nothing', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue(SOME_DOCS);
    const model = fakeModel({
      findExec,
      aggregateExec: jest
        .fn<Promise<unknown>, []>()
        .mockResolvedValueOnce([]) // the words as typed
        .mockResolvedValue([{ _id: 'a' }, { _id: 'b' }]), // the author
      indexes: [{ name: 'positives_text' }],
    });
    const count = counts(
      jest.fn().mockResolvedValueOnce(zero).mockResolvedValue({ total: 2, totalRelation: 'eq' }),
      jest.fn(),
    );
    const service = await withTextIndex(model, count);

    const result = await service.search({ q: 'silvio c.e. tosatto' });

    expect(result.total).toBe(2);
    expect(result.search?.matched).toBe('author');
    expect(result.timedOut).toBeUndefined();
    expect(JSON.stringify(model.aggregate.mock.calls[1][0])).toContain('tosatto S');
  });

  it('reads a rare filter value in one pass once the count says it is rare', async () => {
    // The _id-ordered page walk never returns in this test; the count does, with 1.
    const never = new Promise<unknown>(() => undefined);
    const findExec = jest
      .fn<Promise<unknown>, []>()
      .mockReturnValueOnce(never) // the ordinary page fetch
      .mockResolvedValueOnce([{ _id: 'a' }]) // every matching id
      .mockResolvedValue([{ _id: 'a' }]); // the document
    const model = fakeModel({ findExec });
    const service = new RecordsService(
      model as never,
      fakeCountService({ total: 1, totalRelation: 'eq' }),
      fakeConfig(),
      fakeTermFrequency(),
    );

    const result = await service.search({ dl: 'morphosource' });

    expect(result).toMatchObject({ total: 1, totalRelation: 'eq' });
    expect(result.items).toHaveLength(1);
    expect(result.timedOut).toBeUndefined();
  });

  it('skips the page walk altogether when a small total is already known', async () => {
    const findExec = jest
      .fn<Promise<unknown>, []>()
      .mockResolvedValueOnce([{ _id: 'b' }, { _id: 'a' }])
      .mockResolvedValue(SOME_DOCS);
    const model = fakeModel({ findExec });
    const count = fakeCountService({ total: 2, totalRelation: 'eq' });
    (count as unknown as { peek: jest.Mock }).peek.mockReturnValue(2);
    const service = new RecordsService(model as never, count, fakeConfig(), fakeTermFrequency());

    const result = await service.search({ fam: 'agentic system', page: '1' });

    expect(result.items.map((doc) => doc._id)).toEqual(['a', 'b']);
    expect((model.find.mock.results[0].value as { sort: jest.Mock }).sort).not.toHaveBeenCalled();
    expect((count as unknown as { count: jest.Mock }).count).not.toHaveBeenCalled();
  });

  it('answers a known zero without touching the database', async () => {
    const model = fakeModel({ findExec: jest.fn<Promise<unknown>, []>().mockResolvedValue([]) });
    const count = fakeCountService();
    (count as unknown as { peek: jest.Mock }).peek.mockReturnValue(0);
    const service = new RecordsService(model as never, count, fakeConfig(), fakeTermFrequency());

    const result = await service.search({ kw: 'Physical AI' });

    expect(result).toMatchObject({ items: [], total: 0, totalRelation: 'eq' });
    expect(model.find).not.toHaveBeenCalled();
  });

  it('takes a short first page as the total, whatever the count fell back to', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue(SOME_DOCS);
    const model = fakeModel({ findExec });
    const count = fakeCountService({ total: 10_000, totalRelation: 'gte' });
    const service = new RecordsService(model as never, count, fakeConfig(), fakeTermFrequency());

    const result = await service.search({ fam: 'physics-informed machine learning' });

    expect(result).toMatchObject({ total: 2, totalRelation: 'eq' });
    expect((count as unknown as { remember: jest.Mock }).remember).toHaveBeenCalledWith(
      expect.any(String),
      2,
    );
  });

  it('reports a proven zero as zero even when the page fetch ran out of time', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockRejectedValue(timeLimit());
    const model = fakeModel({ findExec });
    const service = new RecordsService(
      model as never,
      fakeCountService({ total: 0, totalRelation: 'eq' }),
      fakeConfig(),
      fakeTermFrequency(),
    );

    const result = await service.search({ kw: 'no such keyword' });

    expect(result).toMatchObject({ items: [], total: 0, totalRelation: 'eq' });
    expect(result.timedOut).toBeUndefined();
  });

  it('reports a filter-only search that ran out of time as exactly that', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockRejectedValue(timeLimit());
    const model = fakeModel({ findExec });
    const service = new RecordsService(
      model as never,
      fakeCountService({ total: 10_000, totalRelation: 'gte' }),
      fakeConfig(),
      fakeTermFrequency(),
    );

    const result = await service.search({ fam: 'deep learning', page: '40' });

    expect(result.timedOut).toBe(true);
    expect(result.items).toEqual([]);
  });
});

/**
 * The responses are the lean documents themselves, so a stored field reaches the client unless the
 * query withholds it. `enrichment_history` (schema v1.8.0) is write-side provenance and must never
 * be served. Every path that fetches whole documents is driven here, and every find/findById it
 * makes must either carry the exclusion or be an inclusion projection (an _id/title candidate
 * fetch), which leaves the field out by construction.
 */
describe('RecordsService / withheld fields', () => {
  const withholds = (projection: unknown): boolean => {
    if (typeof projection !== 'object' || projection === null) return false;
    const values = Object.values(projection);
    const inclusion = values.length > 0 && values.every((v) => v === 1);
    return inclusion || (projection as Record<string, unknown>).enrichment_history === 0;
  };

  it('withholds enrichment_history on every whole-document fetch', async () => {
    const findExec = jest.fn<Promise<unknown>, []>().mockResolvedValue(SOME_DOCS);
    const model = fakeModel({
      findExec,
      aggregateExec: jest
        .fn<Promise<unknown>, []>()
        .mockResolvedValue([{ _id: 'a', score: 1, publication_metadata: { title: 'x' } }]),
      indexes: [{ name: 'positives_text' }],
    });
    const service = new RecordsService(
      model as never,
      fakeCountService({ total: 2, totalRelation: 'eq' }),
      fakeConfig(),
      fakeTermFrequency(),
    );
    await service.onModuleInit();

    await service.search({}); // filter-only, _id order
    await service.search({ sort: 'year_desc' }); // sorted ids, then fetchByIds
    await service.search({ q: 'dome*' }); // scan path, the promoted tier then the rest
    await service.search({ q: 'dome*', page: '3' }); // scan path, past the promoted tier
    await service.search({ q: 'dome' }); // index path
    await service.search({ q: 'https://doi.org/10.1016/j.synbio.2026.06.002' }); // identifier
    await service.findByPid('04fc0915-fded-5146-8847-4da33cf3a059');

    const calls = [...model.find.mock.calls, ...model.findById.mock.calls] as unknown[][];
    expect(calls.length).toBeGreaterThan(5);
    for (const call of calls) expect(withholds(call[1])).toBe(true);
    expect(model.findById).toHaveBeenCalledWith(
      '04fc0915-fded-5146-8847-4da33cf3a059',
      PUBLIC_RECORD_PROJECTION,
    );
  });
});
