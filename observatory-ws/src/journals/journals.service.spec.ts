import { Model } from 'mongoose';
import { RecordDocument } from '../records/schemas/record.schema';
import { JournalTotalsDocument } from '../database/journal-totals-model.module';
import {
  JournalsService,
  RawJournalGroup,
  SERIES_START,
  buildJournalPipeline,
  indexTotals,
  shapeJournalTable,
} from './journals.service';

/** Builds the aggregation's own output shape, so the tests exercise the real contract. `key` is
 *  the record's publication_metadata.journal_ids.key (null: not keyed). */
function group(
  journal: string | null,
  buckets: [number | null, string | null, number, number?, number?][],
  key: string | null = null,
): RawJournalGroup {
  return {
    _id: { k: key, j: journal },
    buckets: buckets.map(([y, c, n, oa, enr]) => ({ y, c, n, oa: oa ?? 0, enr: enr ?? 0 })),
  };
}

const AS_OF = {
  ledger_query_sha256: 'abc',
  pdate_through: '2026-09-10',
  idate_through: '2026-09-15',
};

function totalsDoc(key: string, total: number, byYear: Record<string, number>, asOf = AS_OF) {
  return { _id: key, total, by_year: byYear, as_of: asOf } as JournalTotalsDocument;
}

/** A JournalTotals model whose find().lean().maxTimeMS().exec() resolves with `docs`. */
function totalsModelOver(docs: JournalTotalsDocument[] | Error): Model<JournalTotalsDocument> {
  const exec =
    docs instanceof Error ? jest.fn().mockRejectedValue(docs) : jest.fn().mockResolvedValue(docs);
  return {
    find: jest.fn().mockReturnValue({
      lean: jest.fn().mockReturnValue({ maxTimeMS: jest.fn().mockReturnValue({ exec }) }),
    }),
  } as unknown as Model<JournalTotalsDocument>;
}

describe('shapeJournalTable', () => {
  it('totals each classification and derives the AI/ML share', () => {
    const table = shapeJournalTable([
      group('Bioinformatics (Oxford, England)', [
        [2020, 'positive', 30, 12, 9],
        [2020, 'negative', 60],
        [2020, 'undeterminable', 10],
      ]),
    ]);
    const row = table.byName.get('Bioinformatics (Oxford, England)')!;
    expect(row).toMatchObject({
      screened: 100,
      positive: 30,
      negative: 60,
      undeterminable: 10,
      positiveRate: 0.3,
      openAccessPositive: 12,
      enriched: 9,
    });
  });

  it('counts enriched entries across every classification and every year bucket', () => {
    // openAccessPositive deliberately only accumulates inside the positive branch; `enriched` does
    // not. It answers "how much of this journal's intake has been through the enrichment pass",
    // which is a question about the intake, not about the positives.
    const table = shapeJournalTable([
      group('Mixed', [
        [2020, 'positive', 10, 0, 4],
        [2021, 'positive', 10, 0, 1],
        [2020, 'negative', 10, 0, 2],
        [null, 'positive', 5, 0, 3],
      ]),
    ]);
    expect(table.byName.get('Mixed')!.enriched).toBe(10);
  });

  it('treats a journal with nothing enriched as zero, not undefined', () => {
    const table = shapeJournalTable([group('Untouched', [[2020, 'positive', 3]])]);
    expect(table.byName.get('Untouched')!.enriched).toBe(0);
  });

  it('zero-fills the gaps in a series rather than joining across them', () => {
    // A chart that draws 2002 straight to 2005 claims three years of output the journal did not
    // have. The empty years have to be present and zero.
    const table = shapeJournalTable([
      group('Sparse journal', [
        [2002, 'positive', 4],
        [2005, 'positive', 6],
      ]),
    ]);
    const row = table.byName.get('Sparse journal')!;
    expect(row.series.map((p) => p.year)).toEqual([2002, 2003, 2004, 2005]);
    expect(row.series.map((p) => p.positive)).toEqual([4, 0, 0, 6]);
    expect(row).toMatchObject({ firstYear: 2002, lastYear: 2005, peakYear: 2005 });
  });

  it('folds the null year bucket into `pre` and keeps it out of the series', () => {
    // The aggregation collapses everything before SERIES_START (and anything with no year at all)
    // into one null bucket. Those are real papers and belong in the totals; they just cannot be
    // placed on a time axis.
    const table = shapeJournalTable([
      group('Old journal', [
        [null, 'positive', 7],
        [null, 'negative', 3],
        [2001, 'positive', 2],
      ]),
    ]);
    const row = table.byName.get('Old journal')!;
    expect(row.pre).toEqual({ screened: 10, positive: 7, published: null });
    expect(row.series).toEqual([{ year: 2001, screened: 2, positive: 2, published: null }]);
    expect(row.screened).toBe(12);
    expect(row.positive).toBe(9);
  });

  it('ranks by AI/ML paper count and excludes journals with none', () => {
    const table = shapeJournalTable([
      group('Few', [[2020, 'positive', 5]]),
      group('Many', [[2020, 'positive', 50]]),
      group('None', [[2020, 'negative', 900]]),
    ]);
    expect(table.rankedNames).toEqual(['title:Many', 'title:Few']);
    expect(table.rankIndex.get('title:Many')).toBe(0);
    expect(table.corpus).toMatchObject({
      journals: 2,
      journalsScreened: 3,
      screened: 955,
      positive: 55,
    });
  });

  it('reports no peak year for a journal with no AI/ML papers', () => {
    const table = shapeJournalTable([group('None', [[2020, 'negative', 12]])]);
    const row = table.byName.get('None')!;
    expect(row.peakYear).toBeNull();
    expect(row.positiveRate).toBe(0);
  });

  it('skips a blank journal name rather than creating an unnameable row', () => {
    expect(shapeJournalTable([group('   ', [[2020, 'positive', 3]])]).rows).toEqual([]);
  });

  it('counts records with no journal into withoutJournal, never into a row or a rank', () => {
    // Preprints carry no journal name. They are not a journal, but they are AI/ML methods papers,
    // and the page has to be able to say how much of the corpus the journal figures leave out.
    const table = shapeJournalTable([
      group('Nature', [
        [2020, 'positive', 20],
        [2020, 'negative', 30],
      ]),
      group(null, [
        [2021, 'positive', 7],
        [null, 'positive', 1],
        [2021, 'negative', 4],
        [2021, 'undeterminable', 2],
      ]),
      group('  ', [[2022, 'positive', 2]]),
    ]);
    expect(table.rows.map((r) => r.journal)).toEqual(['Nature']);
    expect(table.rankedNames).toEqual(['title:Nature']);
    expect(table.corpus).toEqual({
      journals: 1,
      journalsScreened: 1,
      screened: 50,
      positive: 20,
      withoutJournal: { screened: 16, positive: 10 },
      totalsAsOf: null,
      journalsWithTotals: 0,
    });
  });
});

describe('JournalsService.detail', () => {
  function serviceOver(raw: ReturnType<typeof group>[]): JournalsService {
    const exec = jest.fn().mockResolvedValue(raw);
    const model = {
      aggregate: jest.fn().mockReturnValue({ option: jest.fn().mockReturnValue({ exec }) }),
    } as unknown as Model<RecordDocument>;
    return new JournalsService(model, totalsModelOver([]));
  }

  it("measures a journal's share against every AI/ML methods paper, preprints included", async () => {
    // The page says "N% of every AI/ML methods paper Observatory holds". Dividing by the
    // journal-named positives alone overstated every journal's share by the preprints' weight.
    const service = serviceOver([
      group('Nature', [[2020, 'positive', 30]]),
      group('Cell', [[2020, 'positive', 10]]),
      group(null, [[2020, 'positive', 10]]),
    ]);
    const detail = await service.detail('Nature');
    expect(detail.shareOfCorpusPositive).toBeCloseTo(30 / 50);
    expect(detail.rank).toBe(1);
    expect(detail.rankOf).toBe(2);
  });
});

describe('buildJournalPipeline', () => {
  /** The pipeline is a plain BSON literal; reading it back as JSON keeps these assertions free of
   *  `any` gymnastics over Mongo's deeply-nested stage types. */
  const stages = (): unknown[] => JSON.parse(JSON.stringify(buildJournalPipeline())) as unknown[];

  it('keeps documents with no usable journal name, grouped under a single null journal', () => {
    // No $match: those records feed corpus.withoutJournal. Every unusable value -- null, missing,
    // empty, or not a string -- has to land on the same null key, not one group per oddity.
    expect(stages()[0]).toMatchObject({
      $group: {
        _id: {
          j: {
            $cond: [
              {
                $and: [
                  { $eq: [{ $type: '$publication_metadata.journal' }, 'string'] },
                  { $ne: ['$publication_metadata.journal', ''] },
                ],
              },
              '$publication_metadata.journal',
              null,
            ],
          },
        },
      },
    });
  });

  it('collapses pre-2000 years into a single null bucket', () => {
    expect(stages()[0]).toMatchObject({
      $group: {
        _id: {
          y: {
            $cond: [
              { $gte: ['$publication_metadata.year', SERIES_START] },
              '$publication_metadata.year',
              null,
            ],
          },
        },
      },
    });
  });

  it('regroups by journal so the driver receives one document per journal, not per year', () => {
    const pipeline = stages();
    expect(pipeline).toHaveLength(2);
    expect(pipeline[1]).toMatchObject({ $group: { _id: { k: '$_id.k', j: '$_id.j' } } });
  });

  it('counts enriched documents on the same test the rest of the service uses', () => {
    // Not `{ $ne: [..., undefined] }` and not a truthiness check: llm_enrichment.provider is
    // present-and-null on every unenriched document, so only an explicit null comparison is right.
    expect(stages()[0]).toMatchObject({
      $group: {
        enr: { $sum: { $cond: [{ $ne: ['$llm_enrichment.provider', null] }, 1, 0] } },
      },
    });
    expect(stages()[1]).toMatchObject({
      $group: { buckets: { $push: { enr: '$enr' } } },
    });
  });
});

describe('JournalsService table lifecycle', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  /** Model whose aggregate().option().exec() resolves with `first`, then returns each promise
   *  from `then` in turn -- so a test controls when a rebuild settles. */
  function serviceWithExecs(
    first: ReturnType<typeof group>[],
    then: Promise<ReturnType<typeof group>[]>[],
  ): { service: JournalsService; aggregate: jest.Mock } {
    const exec = jest.fn<() => Promise<ReturnType<typeof group>[]>>();
    exec.mockResolvedValueOnce(first);
    for (const p of then) exec.mockReturnValueOnce(p);
    const aggregate = jest.fn().mockReturnValue({ option: jest.fn().mockReturnValue({ exec }) });
    const model = { aggregate } as unknown as Model<RecordDocument>;
    return { service: new JournalsService(model, totalsModelOver([])), aggregate };
  }

  it('shares ONE aggregation across concurrent cold requests', async () => {
    // The UI fires the list and the detail in parallel on landing; before StaleWhileRevalidate
    // each started its own full-collection aggregation on a cold table.
    const { service, aggregate } = serviceWithExecs([group('Nature', [[2020, 'positive', 5]])], []);
    const [list, detail] = await Promise.all([
      service.list(undefined, 'count', 50, 0),
      service.detail('Nature'),
    ]);
    expect(list.rows[0].journal).toBe('Nature');
    expect(detail.journal.positive).toBe(5);
    expect(aggregate).toHaveBeenCalledTimes(1);
  });

  it('past the TTL, serves the stale table immediately while one rebuild is still pending', async () => {
    jest.useFakeTimers();
    let resolveRebuild!: (v: ReturnType<typeof group>[]) => void;
    const pending = new Promise<ReturnType<typeof group>[]>((res) => {
      resolveRebuild = res;
    });
    const { service, aggregate } = serviceWithExecs(
      [group('Nature', [[2020, 'positive', 5]])],
      [pending],
    );

    await service.list(undefined, 'count', 50, 0);
    jest.advanceTimersByTime(24 * 60 * 60 * 1000 + 1);

    // Stale answer, no waiting on the pending aggregation; exactly one rebuild started.
    const stale = await service.list(undefined, 'count', 50, 0);
    expect(stale.rows[0].positive).toBe(5);
    await service.detail('Nature');
    expect(aggregate).toHaveBeenCalledTimes(2);

    resolveRebuild([group('Nature', [[2020, 'positive', 9]])]);
    // The rebuild awaits the aggregation and the JournalTotals read together, then swaps the
    // table in; let those promise hops settle (no timer is involved).
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const fresh = await service.list(undefined, 'count', 50, 0);
    expect(fresh.rows[0].positive).toBe(9);
  });
});

describe('journal keys and Europe PMC totals (schema v1.10.0)', () => {
  it('groups title variants of one journal on their key and shows the most frequent title', () => {
    const table = shapeJournalTable([
      group('PloS one', [[2020, 'positive', 2]], 'nlm:101285081'),
      group(
        'PLoS One',
        [
          [2020, 'positive', 30],
          [2020, 'negative', 70],
        ],
        'nlm:101285081',
      ),
    ]);
    expect(table.rows).toHaveLength(1);
    const row = table.rows[0];
    expect(row).toMatchObject({
      journal: 'PLoS One',
      key: 'nlm:101285081',
      screened: 102,
      positive: 32,
    });
    expect(row.titles).toEqual(['PLoS One', 'PloS one']);
    expect(table.byName.get('PloS one')).toBe(row);
    expect(table.byName.get('nlm:101285081')).toBe(row);
    expect(table.rankedNames).toEqual(['nlm:101285081']);
  });

  it('folds unkeyed records into the one key their title maps to, and no further', () => {
    const table = shapeJournalTable([
      group('Nature', [[2020, 'positive', 10]], 'nlm:0410462'),
      group('Nature', [[2021, 'positive', 3]]),
      // A title that two keys carry is ambiguous: its unkeyed records stay a row of their own.
      group('Cell', [[2020, 'positive', 1]], 'nlm:1'),
      group('Cell', [[2020, 'positive', 1]], 'nlm:2'),
      group('Cell', [[2020, 'positive', 4]]),
    ]);
    expect(table.byName.get('nlm:0410462')!.positive).toBe(13);
    expect(table.rows.map((r) => r.key ?? `title:${r.journal}`).sort()).toEqual(
      ['nlm:0410462', 'nlm:1', 'nlm:2', 'title:Cell'].sort(),
    );
  });

  it('joins the Europe PMC total, the share of output and the per-year output', () => {
    const totals = indexTotals([
      totalsDoc('nlm:9808944', 19722, { pre: 276, '2020': 979, '2021': 1000 }),
    ]);
    const table = shapeJournalTable(
      [
        group(
          'Bioinformatics (Oxford, England)',
          [
            [2020, 'positive', 300],
            [2021, 'negative', 50],
            [null, 'positive', 2],
          ],
          'nlm:9808944',
        ),
        group('Unkeyed', [[2020, 'positive', 1]]),
      ],
      totals,
    );
    const row = table.byName.get('nlm:9808944')!;
    expect(row.published).toBe(19722);
    expect(row.aiShareOfOutput).toBeCloseTo(302 / 19722);
    expect(row.series.map((p) => p.published)).toEqual([979, 1000]);
    expect(row.pre.published).toBe(276);
    expect(table.byName.get('Unkeyed')!).toMatchObject({ published: null, aiShareOfOutput: null });
    expect(table.corpus.totalsAsOf).toEqual({
      pdateThrough: '2026-09-10',
      idateThrough: '2026-09-15',
    });
    expect(table.corpus.journalsWithTotals).toBe(1);
  });

  it('refuses a collection holding two cutoffs rather than mixing windows', () => {
    const warn = jest.fn();
    const index = indexTotals(
      [
        totalsDoc('nlm:1', 10, {}),
        totalsDoc('nlm:2', 10, {}, { ...AS_OF, idate_through: '2026-12-01' }),
      ],
      warn,
    );
    expect(index.asOf).toBeNull();
    expect(index.byKey.size).toBe(0);
    expect(warn).toHaveBeenCalled();
  });

  function serviceWith(
    raw: RawJournalGroup[],
    totals: JournalTotalsDocument[] | Error,
  ): JournalsService {
    const exec = jest.fn().mockResolvedValue(raw);
    const model = {
      aggregate: jest.fn().mockReturnValue({ option: jest.fn().mockReturnValue({ exec }) }),
    } as unknown as Model<RecordDocument>;
    return new JournalsService(model, totalsModelOver(totals));
  }

  it('ranks by share of output above the published floor', async () => {
    const service = serviceWith(
      [
        group('Big', [[2020, 'positive', 500]], 'nlm:1'),
        group('Focused', [[2020, 'positive', 80]], 'nlm:2'),
        group('Tiny', [[2020, 'positive', 9]], 'nlm:3'),
        group('Unknown', [[2020, 'positive', 50]]),
      ],
      [totalsDoc('nlm:1', 50000, {}), totalsDoc('nlm:2', 200, {}), totalsDoc('nlm:3', 10, {})],
    );
    const list = await service.list(undefined, 'output', 50, 0, 100);
    expect(list.rows.map((r) => r.journal)).toEqual(['Focused', 'Big']);
    expect(list.minPublished).toBe(100);
    expect(list.rows[0]).toMatchObject({ published: 200, aiShareOfOutput: 0.4, key: 'nlm:2' });
  });

  it('serves every other figure when the totals collection cannot be read', async () => {
    const service = serviceWith(
      [group('Nature', [[2020, 'positive', 5]], 'nlm:1')],
      new Error('down'),
    );
    const detail = await service.detail('Nature');
    expect(detail.journal).toMatchObject({ positive: 5, published: null });
    expect(detail.corpus.totalsAsOf).toBeNull();
  });

  it('finds a journal by key and by any of its titles', async () => {
    const service = serviceWith(
      [
        group('PLoS One', [[2020, 'positive', 5]], 'nlm:7'),
        group('PloS one', [[2020, 'positive', 1]], 'nlm:7'),
      ],
      [],
    );
    expect((await service.detail('nlm:7')).journal.positive).toBe(6);
    expect((await service.detail('PloS one')).journal.journal).toBe('PLoS One');
    const found = await service.list('plos', 'count', 50, 0);
    expect(found.rows).toHaveLength(1);
  });
});
