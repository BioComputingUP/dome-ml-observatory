/**
 * Shapes returned by observatory-ws's /api/journals endpoints.
 *
 * Mirrors observatory-ws/src/journals/journals.service.ts field for field, duplicated rather than
 * shared -- there is no `-core` package between the two apps (see AGENTS.md). If a field changes
 * there, change it here.
 */

/** count: AI/ML papers. density: their share of what was screened. output: their share of
 *  everything the journal published in Europe PMC up to the corpus cutoff. */
export type JournalSort = 'count' | 'density' | 'output';

export interface JournalYearPoint {
  year: number;
  screened: number;
  positive: number;
  /** Everything the journal published in Europe PMC that year, up to the corpus cutoff; null
   *  when the journal has no total. */
  published: number | null;
}

/** A journal's row without its year series -- what the list endpoint returns. */
export interface JournalListRow {
  /** Display name: the corpus's most frequent title for the journal. */
  journal: string;
  /** The journal key ("nlm:<id>", ...) rows are grouped on; null for a journal not yet keyed. */
  key: string | null;
  /** Every title the corpus stores for the journal, most frequent first. A records search must
   *  pass all of them to find every paper the row counts. */
  titles: string[];
  /** Papers Observatory ingested and classified from this journal: what matched its AI/ML search
   *  space. NOT the journal's total output -- that is `published`. */
  screened: number;
  positive: number;
  negative: number;
  undeterminable: number;
  /** positive / screened, 0-1. */
  positiveRate: number;
  openAccessPositive: number;
  /** Records from this journal that have been through the enrichment pass, across every
   *  classification. Zero for most journals -- enrichment has only run on a few so far. */
  enriched: number;
  firstYear: number | null;
  lastYear: number | null;
  peakYear: number | null;
  /** The journal's whole Europe PMC output up to `corpus.totalsAsOf`; null without a total. */
  published: number | null;
  /** positive / published, 0-1; null without a total. */
  aiShareOfOutput: number | null;
}

export interface JournalRow extends JournalListRow {
  /** Contiguous and zero-filled from the journal's first year onwards. */
  series: JournalYearPoint[];
  /** Papers before 2000, plus any with no year recorded -- real, but not placeable on the axis. */
  pre: { screened: number; positive: number; published: number | null };
}

/** Mirrors observatory-ws's JournalCorpusTotals. `screened` and `positive` count only records that
 *  carry a journal name; `withoutJournal` is everything else (almost all preprints), and the two
 *  add up to the whole corpus -- from the same aggregation, so the sums are one snapshot. */
export interface JournalCorpusTotals {
  journals: number;
  journalsScreened: number;
  screened: number;
  positive: number;
  withoutJournal: { screened: number; positive: number };
  /** The cutoff `published` was counted to (the corpus's own), or null when no totals are loaded. */
  totalsAsOf: { pdateThrough: string; idateThrough: string } | null;
  journalsWithTotals: number;
}

export interface JournalListResult {
  generated: string;
  sort: JournalSort;
  minScreened: number;
  minPublished: number;
  total: number;
  corpus: JournalCorpusTotals;
  rows: JournalListRow[];
}

export interface JournalDetailResult {
  generated: string;
  corpus: JournalCorpusTotals;
  journal: JournalRow;
  rank: number;
  rankOf: number;
  shareOfCorpusPositive: number;
}
