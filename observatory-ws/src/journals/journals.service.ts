import {
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { StaleWhileRevalidate } from '../common/stale-while-revalidate';
import { RecordDocument } from '../records/schemas/record.schema';
import { rankFacetMatches } from '../facets/facets.service';
import {
  JOURNAL_TOTALS_MODEL,
  JournalTotalsDocument,
} from '../database/journal-totals-model.module';

/**
 * First year the per-journal trend series covers. Everything earlier is folded into a single
 * `pre` bucket rather than dropped -- a journal's pre-2000 output still belongs in its totals, it
 * just isn't worth 40 near-empty points on a chart.
 */
export const SERIES_START = 2000;

/** Default floor on `screened` for the AI/ML-share ranking. Without one, a journal with two
 *  screened papers and two positives tops the list at 100% and the ranking is noise. */
export const DEFAULT_MIN_SCREENED = 100;

/** Default floor on `published` for the share-of-output ranking, for the same reason. */
export const DEFAULT_MIN_PUBLISHED = 100;

/**
 * count: AI/ML methods papers. density: their share of what the Observatory screened from the
 * journal. output: their share of everything the journal published in Europe PMC up to the corpus
 * cutoff (the JournalTotals collection) -- the lens that separates journals that publish mostly
 * AI/ML from large journals that publish many AI/ML papers among many more.
 */
export type JournalSort = 'count' | 'density' | 'output';

export interface JournalYearPoint {
  year: number;
  screened: number;
  positive: number;
  /** Everything the journal published in Europe PMC that year, up to the corpus cutoff; null when
   *  the journal has no total (no ISSN, or totals not loaded). */
  published: number | null;
}

/** One journal's row in the cached table. `screened` is what Observatory ingested and classified
 *  from this journal -- the records matching its AI/ML search space -- and `published` is the
 *  journal's whole Europe PMC output to the same cutoff (schema v1.10.0, JournalTotals). */
export interface JournalRow {
  /** Display name: the corpus's most frequent title for this journal. */
  journal: string;
  /** `publication_metadata.journal_ids.key` ("nlm:<id>", "issn:<ISSN>", ...); null for a journal
   *  whose records carry no key yet. Rows are grouped on it, so title variants are one row. */
  key: string | null;
  /** Every title the corpus stores for this journal, most frequent first. Search by journal must
   *  pass all of them (`?jrnl=A&jrnl=B`) to find every paper the row counts. */
  titles: string[];
  screened: number;
  positive: number;
  negative: number;
  undeterminable: number;
  /** positive / screened, 0-1. The "AI/ML share" lens ranks on this. */
  positiveRate: number;
  /** Open-access count among this journal's AI/ML methods papers. */
  openAccessPositive: number;
  /** Records from this journal that have been through the enrichment pass, on the same test used
   *  everywhere else in the codebase: `llm_enrichment.provider` is non-null (see
   *  records.query.ts's enrichedOnly clause and StatsService). Counted across every
   *  classification, not just the positives -- the figure answers "how much of this journal's
   *  intake is enriched", and enrichment has only ever run on positives anyway. */
  enriched: number;
  firstYear: number | null;
  lastYear: number | null;
  /** Year with the most AI/ML methods papers; null when the journal has none. */
  peakYear: number | null;
  /** The journal's whole Europe PMC output up to the corpus cutoff (`corpus.totalsAsOf`), or null
   *  when it has no total. */
  published: number | null;
  /** positive / published, 0-1; null without a total. The "share of output" lens ranks on this. */
  aiShareOfOutput: number | null;
  /** SERIES_START onwards, contiguous, zero-filled. */
  series: JournalYearPoint[];
  /** Everything before SERIES_START, collapsed. */
  pre: { screened: number; positive: number; published: number | null };
}

/** A row without its year series -- what the list endpoint returns, so a 50-row page stays small. */
export type JournalListRow = Omit<JournalRow, 'series' | 'pre'>;

export interface JournalCorpusTotals {
  /** Journals carrying at least one AI/ML methods paper. */
  journals: number;
  /** Journals seen at all, including those whose every paper was screened out. */
  journalsScreened: number;
  /** Screened records that carry a journal name -- journal-scoped, not the whole corpus. */
  screened: number;
  /** AI/ML methods papers that carry a journal name -- journal-scoped, not the whole corpus. */
  positive: number;
  /** Records with no journal name, almost all of them preprints (Europe PMC returns no journal for
   *  a SRC:PPR record). Added to `screened`/`positive` it gives the corpus-wide totals, from the
   *  same aggregation, so a page can say how much of the corpus the journal figures cover without
   *  a second request to /api/stats. */
  withoutJournal: { screened: number; positive: number };
  /** The cutoff the journals' `published` figures were counted to -- the coverage ledger's, the same
   *  population the corpus was fetched from -- or null when no totals are loaded. */
  totalsAsOf: { pdateThrough: string; idateThrough: string } | null;
  /** Journals with at least one AI/ML methods paper that carry a `published` total. */
  journalsWithTotals: number;
}

export interface JournalListResult {
  generated: string;
  sort: JournalSort;
  minScreened: number;
  minPublished: number;
  /** Rows matching the query before `limit` was applied. */
  total: number;
  corpus: JournalCorpusTotals;
  rows: JournalListRow[];
}

export interface JournalDetailResult {
  generated: string;
  corpus: JournalCorpusTotals;
  journal: JournalRow;
  /** 1-based rank by AI/ML paper count among journals with at least one. */
  rank: number;
  rankOf: number;
  /** Share of ALL Observatory AI/ML methods papers this journal accounts for, 0-1 -- measured
   *  against the corpus-wide positives, preprints included, not just those with a journal. */
  shareOfCorpusPositive: number;
}

interface JournalTable {
  generated: string;
  rows: JournalRow[];
  /** Every title and every key -> its row, so `?j=` takes either (old links name a title). */
  byName: Map<string, JournalRow>;
  /** Row ids (key, else "title:<name>") ordered by positive count, descending -- the rank lookup. */
  rankedNames: string[];
  rankIndex: Map<string, number>;
  corpus: JournalCorpusTotals;
}

/** A row's identity: its journal key, or its title for records not yet keyed. */
export function rowId(row: Pick<JournalRow, 'key' | 'journal'>): string {
  return row.key ?? `title:${row.journal}`;
}

/** The JournalTotals the table joins on, keyed by journal key. */
export interface TotalsIndex {
  asOf: { pdateThrough: string; idateThrough: string } | null;
  byKey: Map<string, { total: number; byYear: Record<string, number> }>;
}

export const NO_TOTALS: TotalsIndex = { asOf: null, byKey: new Map() };

/** Same 24h as StatsService/CountService, and for the same reason: the corpus is rebuilt every
 *  two months, not continuously. */
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** This aggregation reads the whole collection once. It runs at boot and at most once a day, so a
 *  generous ceiling is right -- far better than a half-built table. */
const AGGREGATION_MAX_TIME_MS = 180_000;

const MAX_LIMIT = 200;

/** Raw shape of the two-stage aggregation's output: one document per (journal key, title) pair.
 *  `k` is null for a record with no journal key (not yet looked up, or a preprint), `j` null for a
 *  record with no journal name. */
export interface RawJournalGroup {
  _id: { k: string | null; j: string | null };
  buckets: { y: number | null; c: string | null; n: number; oa: number; enr: number }[];
}

/**
 * Per-journal corpus figures and year-by-year trends.
 *
 * Nothing here queries Mongo per request. One aggregation over the whole collection builds a
 * compact in-memory table (one row per journal, a few MB) at boot, and every endpoint is then a
 * pure read from it. That is deliberate: the MongoDB server is a shared host carrying several other
 * production databases, and grouping the whole collection by journal-and-year is not something to
 * do on a page view. It also needs no new index -- the cost is one sequential pass per restart,
 * bounded by the 24h TTL, with no writes and nothing outside dome_observatory.Content touched.
 *
 * Warm-up is awaited in onModuleInit and non-fatal, matching StatsService -- it is part of why
 * boot takes as long as it does (AGENTS.md, "Boot-time warm-up is a contract"). After boot, no
 * request ever waits on the aggregation again: at the 24h expiry the stale table keeps answering
 * while StaleWhileRevalidate runs ONE background rebuild, logged below. Before that class, the
 * first request after expiry waited the whole aggregation out inline, and every request landing
 * during it started another -- one visitor could fire three concurrent full-collection scans.
 *
 * Measured against the MongoDB server, 2026-09-03: the aggregation takes ~24s over the VPN
 * (4.75s on the production host itself, container log 2026-09-26). Requests off the warm table
 * are 12-16ms.
 *
 * The rows, ranks and `corpus.screened`/`corpus.positive` cover only the records that carry a
 * journal name -- 819,129 of 876,324 on 2026-09-25; preprints have none -- so they are
 * journal-scoped and must be labelled as such rather than presented as corpus-wide. The records
 * without one are still counted, into `corpus.withoutJournal`, which is what lets a journal's share
 * be measured against every AI/ML methods paper and lets a page state the gap.
 */
@Injectable()
export class JournalsService implements OnModuleInit {
  private readonly logger = new Logger(JournalsService.name);
  private readonly table = new StaleWhileRevalidate<JournalTable>(
    CACHE_TTL_MS,
    () => this.buildTable(),
    {
      onError: (err) =>
        this.logger.warn(
          `Background journal-table rebuild failed (stale table still served): ${String(err)}`,
        ),
    },
  );

  constructor(
    @InjectModel('Content') private readonly model: Model<RecordDocument>,
    @InjectModel(JOURNAL_TOTALS_MODEL) private readonly totalsModel: Model<JournalTotalsDocument>,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.table.get();
    } catch (err) {
      this.logger.warn(
        `Journal table warm-up failed (non-fatal, will retry lazily): ${String(err)}`,
      );
    }
  }

  async list(
    q: string | undefined,
    sort: JournalSort,
    limit: number,
    minScreened: number,
    minPublished: number = DEFAULT_MIN_PUBLISHED,
  ): Promise<JournalListResult> {
    const table = await this.getTable();
    const boundedLimit = Math.min(Math.max(limit, 1), MAX_LIMIT);

    // Only journals that actually contribute to the corpus can be ranked -- a journal whose every
    // paper was screened out has a 0% share and belongs in neither lens.
    let rows = table.rows.filter((r) => r.positive > 0);

    const needle = q?.trim().toLowerCase();
    if (needle) {
      // Ranked by the same rules as the search page's journal typeahead (prefix beats word-start
      // beats substring), so a journal search behaves identically in both places.
      // Matched against every title of a journal, so a variant spelling still finds its row.
      const names = new Set(
        rankFacetMatches(
          rows.flatMap((r) => r.titles),
          needle,
          MAX_LIMIT,
        ),
      );
      rows = rows.filter((r) => r.titles.some((t) => names.has(t)));
    }

    if (sort === 'output') {
      rows = rows
        .filter((r) => r.published !== null && r.published >= minPublished)
        .sort(
          (a, b) => (b.aiShareOfOutput ?? 0) - (a.aiShareOfOutput ?? 0) || b.positive - a.positive,
        );
    } else if (sort === 'density') {
      rows = rows
        .filter((r) => r.screened >= minScreened)
        .sort((a, b) => b.positiveRate - a.positiveRate || b.positive - a.positive);
    } else {
      rows = [...rows].sort(
        (a, b) => b.positive - a.positive || a.journal.localeCompare(b.journal),
      );
    }

    return {
      generated: table.generated,
      sort,
      minScreened,
      minPublished,
      total: rows.length,
      corpus: table.corpus,
      rows: rows.slice(0, boundedLimit).map(toListRow),
    };
  }

  async detail(journal: string): Promise<JournalDetailResult> {
    const table = await this.getTable();
    const row = table.byName.get(journal);
    if (!row) {
      throw new NotFoundException(
        `No journal named "${journal}" in the corpus. Names are matched exactly, or pass the ` +
          `journal key ("nlm:<id>") -- use GET /api/journals?q=... or /api/facets/journal to ` +
          `find the exact spelling.`,
      );
    }
    const rank = table.rankIndex.get(rowId(row));
    const allPositive = table.corpus.positive + table.corpus.withoutJournal.positive;
    return {
      generated: table.generated,
      corpus: table.corpus,
      journal: row,
      rank: rank === undefined ? 0 : rank + 1,
      rankOf: table.rankedNames.length,
      shareOfCorpusPositive: allPositive ? row.positive / allPositive : 0,
    };
  }

  /** The one greppable line per build, boot and lazy alike -- the lazy rebuild used to be
   *  invisible in production logs. */
  private async buildTable(): Promise<JournalTable> {
    const started = Date.now();
    const [raw, totals] = await Promise.all([
      this.model
        .aggregate<RawJournalGroup>(buildJournalPipeline())
        .option({ maxTimeMS: AGGREGATION_MAX_TIME_MS, allowDiskUse: true })
        .exec(),
      this.loadTotals(),
    ]);
    const table = shapeJournalTable(raw, totals);
    this.logger.log(
      `Journal table built: ${table.rows.length} journals (${table.corpus.journals} with at ` +
        `least one AI/ML methods paper, ${table.corpus.journalsWithTotals} with a Europe PMC ` +
        `total as of ${table.corpus.totalsAsOf?.idateThrough ?? 'none'}) in ` +
        `${Date.now() - started}ms`,
    );
    return table;
  }

  /** The JournalTotals collection, ~8k small documents. Never fatal: without it the page loses the
   *  share-of-output lens and says so, but every other figure stands. A collection holding more than
   *  one cutoff (a load interrupted mid-way) is not used at all -- mixing cutoffs would put a
   *  numerator and a denominator from different windows side by side. */
  private async loadTotals(): Promise<TotalsIndex> {
    try {
      const docs = await this.totalsModel
        .find({ status: 'ok' }, { total: 1, by_year: 1, as_of: 1 })
        .lean<JournalTotalsDocument[]>()
        .maxTimeMS(AGGREGATION_MAX_TIME_MS)
        .exec();
      return indexTotals(docs, (msg) => this.logger.warn(msg));
    } catch (err) {
      this.logger.warn(`JournalTotals unavailable (share of output disabled): ${String(err)}`);
      return NO_TOTALS;
    }
  }

  /** Only a first fill can throw here (no table yet, and the shared build failed); once a table
   *  exists this resolves immediately, stale or not. */
  private async getTable(): Promise<JournalTable> {
    try {
      return await this.table.get();
    } catch (err) {
      this.logger.warn(`Journal aggregation failed: ${String(err)}`);
      throw new ServiceUnavailableException('Journal statistics are temporarily unavailable');
    }
  }
}

/**
 * Grouped twice on purpose. The first $group reduces the whole collection to one row per
 * journal/year/classification; the second collapses those into one document per journal, so what
 * crosses the wire is one small document per journal rather than several hundred thousand.
 * Pre-SERIES_START years collapse into a single null bucket in the first stage, which cuts the
 * intermediate cardinality substantially and costs nothing the page would have shown.
 *
 * There is no $match: a record with no usable journal name (null, missing, empty, or not a string)
 * is grouped under a null journal instead of dropped, so the table can report the corpus-wide totals
 * alongside the journal-scoped ones. The collection has no journal index, so a $match saved nothing
 * -- the pass is a full scan either way.
 */
export function buildJournalPipeline() {
  return [
    {
      $group: {
        _id: {
          // v1.10.0: the journal key, so title variants of one journal group together. Null when
          // the record has none yet (or it is "", looked up with none).
          k: {
            $cond: [
              {
                $and: [
                  { $eq: [{ $type: '$publication_metadata.journal_ids.key' }, 'string'] },
                  { $ne: ['$publication_metadata.journal_ids.key', ''] },
                ],
              },
              '$publication_metadata.journal_ids.key',
              null,
            ],
          },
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
          y: {
            $cond: [
              { $gte: ['$publication_metadata.year', SERIES_START] },
              '$publication_metadata.year',
              null,
            ],
          },
          c: '$llm_classification.classification',
        },
        n: { $sum: 1 },
        oa: { $sum: { $cond: [{ $eq: ['$source.access.open_access', true] }, 1, 0] } },
        // Same expression StatsService and records.query.ts's enrichedOnly filter use, so "enriched"
        // means one thing across the whole service rather than three subtly different things.
        enr: { $sum: { $cond: [{ $ne: ['$llm_enrichment.provider', null] }, 1, 0] } },
      },
    },
    {
      $group: {
        _id: { k: '$_id.k', j: '$_id.j' },
        buckets: { $push: { y: '$_id.y', c: '$_id.c', n: '$n', oa: '$oa', enr: '$enr' } },
      },
    },
  ];
}

/** Drops the per-year series so a 50-row listing stays a few KB rather than carrying ~27 points
 *  per journal that the list view never draws. */
function toListRow(row: JournalRow): JournalListRow {
  return {
    journal: row.journal,
    key: row.key,
    titles: row.titles,
    screened: row.screened,
    positive: row.positive,
    negative: row.negative,
    undeterminable: row.undeterminable,
    positiveRate: row.positiveRate,
    openAccessPositive: row.openAccessPositive,
    enriched: row.enriched,
    firstYear: row.firstYear,
    lastYear: row.lastYear,
    peakYear: row.peakYear,
    published: row.published,
    aiShareOfOutput: row.aiShareOfOutput,
  };
}

/** JournalTotals documents -> the index the table joins on. Pure, for the tests. */
export function indexTotals(
  docs: Pick<JournalTotalsDocument, '_id' | 'total' | 'by_year' | 'as_of'>[],
  warn: (msg: string) => void = () => undefined,
): TotalsIndex {
  const cutoffs = new Set(docs.map((d) => `${d.as_of?.pdate_through}|${d.as_of?.idate_through}`));
  if (docs.length === 0) return NO_TOTALS;
  if (cutoffs.size !== 1) {
    warn(`JournalTotals holds ${cutoffs.size} cutoffs (${[...cutoffs].join(', ')}); not used`);
    return NO_TOTALS;
  }
  const byKey = new Map<string, { total: number; byYear: Record<string, number> }>();
  for (const d of docs) {
    if (typeof d.total === 'number') byKey.set(d._id, { total: d.total, byYear: d.by_year ?? {} });
  }
  const { pdate_through, idate_through } = docs[0].as_of;
  return { asOf: { pdateThrough: pdate_through, idateThrough: idate_through }, byKey };
}

/**
 * Turns the aggregation output into the cached table.
 *
 * Exported and pure so the shaping rules -- zero-filled contiguous series, the pre-2000 fold, the
 * peak-year tiebreak, the grouping on the journal key and the join to the totals -- can be tested
 * without a Mongo model or a boot-time cache load, exactly as rankFacetMatches is in FacetsService.
 *
 * Grouping (schema v1.10.0): records are grouped on `publication_metadata.journal_ids.key`, so
 * "PloS one" and "PLoS One" are one journal. A record with no key yet joins the key its title maps
 * to when that title maps to exactly one key; otherwise it stays a row of its own, by title.
 */
export function shapeJournalTable(
  raw: RawJournalGroup[],
  totals: TotalsIndex = NO_TOTALS,
): JournalTable {
  const withoutJournal = { screened: 0, positive: 0 };

  // A title's keys, from the records that carry one -- what an unkeyed record of that title joins.
  const keysOfTitle = new Map<string, Set<string>>();
  for (const group of raw) {
    const { k, j } = group._id;
    if (k && isTitle(j)) {
      const keys = keysOfTitle.get(j) ?? new Set<string>();
      keys.add(k);
      keysOfTitle.set(j, keys);
    }
  }

  interface Acc {
    key: string | null;
    titleCounts: Map<string, number>;
    buckets: RawJournalGroup['buckets'];
  }
  const accs = new Map<string, Acc>();
  for (const group of raw) {
    const { k, j } = group._id;
    let key: string | null = k;
    if (!key && isTitle(j)) {
      const keys = keysOfTitle.get(j);
      if (keys?.size === 1) key = [...keys][0];
    }
    if (!key && !isTitle(j)) {
      // No journal to make a row of, but still papers in the corpus: counted, never ranked.
      for (const bucket of group.buckets) {
        const n = bucket.n ?? 0;
        withoutJournal.screened += n;
        if (bucket.c === 'positive') withoutJournal.positive += n;
      }
      continue;
    }
    const id = key ?? `title:${j}`;
    const acc: Acc = accs.get(id) ?? { key, titleCounts: new Map<string, number>(), buckets: [] };
    if (isTitle(j)) {
      const n = group.buckets.reduce((sum, b) => sum + (b.n ?? 0), 0);
      acc.titleCounts.set(j, (acc.titleCounts.get(j) ?? 0) + n);
    }
    acc.buckets.push(...group.buckets);
    accs.set(id, acc);
  }

  const rows: JournalRow[] = [];
  for (const acc of accs.values()) {
    // Most frequent title first; ties alphabetical so the display name is stable build to build.
    const titles = [...acc.titleCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([t]) => t);
    const journal = titles[0] ?? acc.key ?? '';
    const total = acc.key ? totals.byKey.get(acc.key) : undefined;

    let screened = 0;
    let positive = 0;
    let negative = 0;
    let undeterminable = 0;
    let openAccessPositive = 0;
    let enriched = 0;
    const pre = { screened: 0, positive: 0, published: total ? (total.byYear.pre ?? 0) : null };
    const byYear = new Map<number, { screened: number; positive: number }>();

    for (const bucket of acc.buckets) {
      const n = bucket.n ?? 0;
      screened += n;
      enriched += bucket.enr ?? 0;
      if (bucket.c === 'positive') {
        positive += n;
        openAccessPositive += bucket.oa ?? 0;
      } else if (bucket.c === 'negative') {
        negative += n;
      } else if (bucket.c === 'undeterminable') {
        undeterminable += n;
      }

      if (bucket.y === null || bucket.y === undefined) {
        // Both the pre-SERIES_START fold and records with no year at all land here. Keeping them
        // in the totals but out of the chart is the honest handling: they are real papers, they
        // just cannot be placed on a time axis.
        pre.screened += n;
        if (bucket.c === 'positive') pre.positive += n;
        continue;
      }

      const point = byYear.get(bucket.y) ?? { screened: 0, positive: 0 };
      point.screened += n;
      if (bucket.c === 'positive') point.positive += n;
      byYear.set(bucket.y, point);
    }

    const years = [...byYear.keys()].sort((a, b) => a - b);
    // Contiguous and zero-filled: a line chart must not join 2004 straight to 2011 as though the
    // intervening years were never screened.
    const series: JournalYearPoint[] = [];
    if (years.length) {
      for (let year = years[0]; year <= years[years.length - 1]; year++) {
        const point = byYear.get(year);
        series.push({
          year,
          screened: point?.screened ?? 0,
          positive: point?.positive ?? 0,
          published: total ? (total.byYear[String(year)] ?? 0) : null,
        });
      }
    }

    let peakYear: number | null = null;
    let peakPositive = 0;
    for (const point of series) {
      if (point.positive > peakPositive) {
        peakPositive = point.positive;
        peakYear = point.year;
      }
    }

    const published = total ? total.total : null;
    rows.push({
      journal,
      key: acc.key,
      titles,
      screened,
      positive,
      negative,
      undeterminable,
      positiveRate: screened ? positive / screened : 0,
      openAccessPositive,
      enriched,
      firstYear: years.length ? years[0] : null,
      lastYear: years.length ? years[years.length - 1] : null,
      peakYear,
      published,
      aiShareOfOutput: published ? positive / published : null,
      series,
      pre,
    });
  }

  // Every key and every title resolves to its row. A title shared by two rows (two journals that
  // happen to have the same name) resolves to the one holding most of its records.
  const byName = new Map<string, JournalRow>();
  const titleWeight = new Map<string, number>();
  for (const row of rows) {
    if (row.key) byName.set(row.key, row);
  }
  for (const row of rows) {
    for (const title of row.titles) {
      const n = accs.get(rowId(row))?.titleCounts.get(title) ?? 0;
      if (n > (titleWeight.get(title) ?? -1)) {
        titleWeight.set(title, n);
        byName.set(title, row);
      }
    }
  }
  const rankedNames = rows
    .filter((r) => r.positive > 0)
    .sort((a, b) => b.positive - a.positive || a.journal.localeCompare(b.journal))
    .map(rowId);
  const rankIndex = new Map(rankedNames.map((id, i) => [id, i]));

  return {
    generated: new Date().toISOString(),
    rows,
    byName,
    rankedNames,
    rankIndex,
    corpus: {
      journals: rankedNames.length,
      journalsScreened: rows.length,
      screened: rows.reduce((sum, r) => sum + r.screened, 0),
      positive: rows.reduce((sum, r) => sum + r.positive, 0),
      withoutJournal,
      totalsAsOf: totals.asOf,
      journalsWithTotals: rows.filter((r) => r.positive > 0 && r.published !== null).length,
    },
  };
}

function isTitle(j: unknown): j is string {
  return typeof j === 'string' && j.trim() !== '';
}
