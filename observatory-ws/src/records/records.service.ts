import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { CountResult, CountService, isTimeLimitExpiry } from './count.service';
import { TermFrequencyService } from './term-frequency.service';
import { TtlCache } from '../common/ttl-cache';
import { PUBLIC_RECORD_PROJECTION, RecordDocument } from './schemas/record.schema';
import { AppConfig } from '../config/configuration';
import {
  buildAuthorProbeFilter,
  buildMongoFilter,
  buildNameRescueFilter,
  buildPagination,
  buildPromotedFilter,
  buildSortSpec,
  buildTextSearch,
  buildTextSearchFilter,
  canonicalCacheKey,
  hasStructuredFilters,
  textOnlyFilters,
  canUseTextIndex,
  DocumentFrequency,
  identifierQuery,
  parseSearchParams,
  PromotedRow,
  queryExpansions,
  rankPromoted,
  rankTextCandidates,
  RawSearchParams,
  RERANK_DEPTH,
  shouldFallBackFromText,
  SortOrder,
  TEXT_INDEX_NAME,
  TextCandidate,
  textSearchWords,
} from './records.query';

/** How the free text was matched, so the page can say so. Absent when there was no free text. */
export interface SearchInfo {
  /**
   *  'word'       whole words and their inflections, served by the index -- the ordinary case.
   *  'prefix'     word beginnings on the scan path: a `*` term, a cleared classification filter,
   *               or the automatic retry after the index found nothing for the words as typed.
   *  'author'     the initials-first name probe answered ("G Farrell").
   *  'identifier' a DOI, PMID or PMCID looked up directly.
   */
  matched: 'word' | 'prefix' | 'author' | 'identifier';
  /** Synonyms the query picked up from the published vocabulary: "svm" also searched as "support
   *  vector machine". Empty when none applied. */
  expansions: { term: string; alternatives: string[] }[];
}

export interface SearchResult {
  items: RecordDocument[];
  total: number;
  totalRelation: 'eq' | 'gte';
  page: number;
  pageSize: number;
  /** True when the search ran out of its time budget before the answer was known (items is [] in
   *  that case) -- distinct from a genuine MongoDB outage, which throws through untouched to
   *  MongoUnavailableFilter's 503 instead (see isSearchTimeout below). Never set beside a proven
   *  zero: an exact `total: 0` is an answer, not a timeout. Reachable on every path, a filter-only
   *  search included (5s budget, and no index behind the facet filters). */
  timedOut?: boolean;
  search?: SearchInfo;
}

/** The promotion tier for one search: the narrower filter whose matches go first, plus the query
 *  text needed to rank them. `filter` is null when there is nothing worth promoting. */
interface Promoted {
  filter: ReturnType<typeof buildPromotedFilter>;
  q: string;
}

/** Every document's _id is a UUID5 string (confirmed against the MongoDB server, 2026-09-01), never a Mongo
 *  ObjectId -- backend/src/routes/records.js's `ObjectId.isValid()` guard is wrong for this data
 *  and is deliberately not ported. Matches any UUID version. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * How many results the promotion tier may reorder on the scan path -- four pages' worth.
 *
 * The bound is what keeps this affordable without an index. Measured against the MongoDB server with
 * an `_id`-only projection: 118-520ms typical for the title tier (`deep learning` 196ms,
 * `graph neural network` 289ms, `random forest` 312ms), rising to ~3.4s only when the tier matches
 * almost nothing and Mongo has to scan the positives to prove it -- the same cost shape a rare term
 * already has on that path, and well inside the 20s free-text budget.
 *
 * Past this depth results fall back to plain `_id` order. That is a deliberate trade: the point is
 * to put the obviously-right answers on page 1, not to rank every positive without an index.
 */
const PROMOTE_CAP = 100;

/** How many records one identifier may resolve to. A DOI names one paper; a correction or an
 *  erratum can share a PMID's neighbourhood, never more than a handful. */
const IDENTIFIER_LIMIT = 20;

/** The ranked heads (RERANK_DEPTH rows of id, score, title and citations -- ~40KB each) kept per
 *  query, so page 2 of the same search, or the same search again, costs one `_id` fetch rather
 *  than the candidate scan. The corpus changes only at a load, which ends with a restart, hence
 *  the day; the entry cap bounds memory at a few tens of MB however varied the traffic. */
const HEAD_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const HEAD_CACHE_ENTRIES = 1_000;

/**
 * True only for a server-side query time-limit expiry (maxTimeMS exceeded on a live, connected
 * The MongoDB server) -- MongoServerError code 50 / codeName 'MaxTimeMSExpired'. Deliberately NOT true for a
 * connection-level failure: a disconnected/unreachable MongoDB server throws a `mongoose.MongooseError`
 * (buffered-command timeout), a completely different class from `mongo.MongoServerError` -- see
 * mongo-unavailable.filter.ts's own comment on that split. That distinction is exactly what keeps
 * this catch from ever masking a real outage as a mere "your search was slow" result: only this
 * one specific, narrow error shape is caught here; everything else (a real outage included)
 * rethrows and reaches MongoUnavailableFilter's 503 unchanged.
 */
function isSearchTimeout(err: unknown): boolean {
  return isTimeLimitExpiry(err);
}

/**
 * One request's time budget, shared by every query it issues.
 *
 * Each query used to be given the whole budget for itself, and a search can issue several in a
 * row: the author probe, the index path, then the scan's promoted tier and its remainder. Measured
 * 2026-12-06, a name the corpus does not hold took 25-32s to answer, against a nominal 20s, and
 * the worst case ran past the proxy's 60s. Every query now gets what is LEFT, so the request as a
 * whole ends on time whatever route it takes.
 */
class Budget {
  private readonly endsAt: number;

  constructor(readonly totalMs: number) {
    this.endsAt = Date.now() + totalMs;
  }

  /** Milliseconds left, never below 1: MongoDB reads maxTimeMS 0 as "no limit". */
  remaining(): number {
    return Math.max(1, this.endsAt - Date.now());
  }
}

/** What one `$text` query came to. `zero` is exact: the index holds nothing for it. */
type TextOutcome =
  | { kind: 'found'; result: Omit<SearchResult, 'page' | 'pageSize'> }
  | { kind: 'zero' }
  | { kind: 'timedOut'; count: CountResult }
  | { kind: 'unusable' };

/** At or under this many matches the scan path reads every matching id in one pass and orders
 *  them in process, instead of walking the collection in `_id` order. See runSmallFetch. An id is
 *  36 characters, so the largest such read is a few hundred KB. */
const SMALL_RESULT = 5_000;

type PageResult = { items: RecordDocument[]; timedOut?: boolean };

/** The first of two page reads to finish with a page; the timeout only if both ran out of time. */
function firstUsable(a: Promise<PageResult>, b: Promise<PageResult>): Promise<PageResult> {
  return new Promise((resolve, reject) => {
    let pending = 2;
    for (const read of [a, b]) {
      read.then((page) => {
        pending -= 1;
        if (!page.timedOut || pending === 0) resolve(page);
      }, reject);
    }
  });
}

@Injectable()
export class RecordsService implements OnModuleInit {
  private readonly logger = new Logger(RecordsService.name);

  /** Whether `positives_text` exists on the collection. Checked once at boot, mirroring how
   *  FacetsService caches its values there. The backend is correct either way: without the index
   *  every search takes the regex path it always took. */
  private textIndexAvailable = false;

  private readonly rankedHeads = new TtlCache<TextCandidate[]>(
    HEAD_CACHE_TTL_MS,
    HEAD_CACHE_ENTRIES,
  );

  constructor(
    @InjectModel('Content') private readonly model: Model<RecordDocument>,
    private readonly countService: CountService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly termFrequency: TermFrequencyService,
  ) {}

  /** The free-text budget (20s): a `q=` search, on either path -- see configuration.ts. */
  private get searchBudgetMs(): number {
    return this.config.get('mongo.searchMaxTimeMs', { infer: true });
  }

  /** The filter-only budget (5s). */
  private get filterBudgetMs(): number {
    return this.config.get('mongo.maxTimeMs', { infer: true });
  }

  /** Non-fatal by design: a failure here means "no index", which is just the slower path. The app
   *  must still boot and serve /api/health when the MongoDB server is unreachable. */
  async onModuleInit(): Promise<void> {
    try {
      // Model.listIndexes(), not collection.listIndexes().toArray() -- the latter is what the raw
      // driver exposes and it is NOT a cursor on Mongoose 8's bundled driver (confirmed live: it
      // throws "toArray is not a function"). The rows are typed as loose Documents either way, so
      // name the one field we read rather than letting an `any` leak into the path decision.
      const specs = (await this.model.listIndexes()) as { name?: string }[];
      this.textIndexAvailable = specs.some((spec) => spec.name === TEXT_INDEX_NAME);
      this.logger.log(
        this.textIndexAvailable
          ? `Text index "${TEXT_INDEX_NAME}" present -- free-text search will use it`
          : `Text index "${TEXT_INDEX_NAME}" absent -- free-text search will use the regex path`,
      );
    } catch (err) {
      this.logger.warn(`Could not list indexes (assuming none): ${String(err)}`);
      this.textIndexAvailable = false;
    }
  }

  async search(raw: RawSearchParams): Promise<SearchResult> {
    const { filters, sort } = parseSearchParams(raw);
    const { page, pageSize, skip } = buildPagination(raw.page, raw.pageSize);
    const filter = buildMongoFilter(filters);
    const cacheKey = canonicalCacheKey(filters);
    const hasFreeText = Boolean(filters.q);
    const budget = new Budget(hasFreeText ? this.searchBudgetMs : this.filterBudgetMs);
    const info = (matched: SearchInfo['matched']): SearchInfo => ({
      matched,
      expansions: hasFreeText ? queryExpansions(filters.q as string) : [],
    });

    // A pasted DOI, PMID or PMCID is a lookup, not a search: no title or abstract contains its own
    // DOI, so free text would answer zero. One equality first; a miss falls through, since a
    // nine-digit number could still be a search term.
    const identifier = identifierQuery(filters);
    if (identifier) {
      const found = await this.findByIdentifier(identifier, skip, pageSize);
      if (found) {
        return { ...found, page, pageSize, search: { matched: 'identifier', expansions: [] } };
      }
    }

    // The promoted tier only ever reorders; `filter` alone still decides what matches, so the
    // count below is unaffected by it.
    const promoted =
      hasFreeText && sort === 'relevance'
        ? { filter: buildPromotedFilter(filters), q: filters.q as string }
        : undefined;

    // An initials-first name ("G Farrell") gets one cheap, narrow question asked first: is anyone in
    // the corpus called that? A hit answers the whole search off the index; a miss is an exact zero
    // and costs one round trip, after which the routing below proceeds untouched. See
    // buildAuthorProbeFilter for why this cannot simply join the composite query.
    if (this.textIndexAvailable) {
      const probe = buildAuthorProbeFilter(filters);
      if (probe) {
        const probed = await this.runTextPath(
          probe,
          filters,
          sort,
          skip,
          pageSize,
          `${cacheKey}|author`,
          budget,
        );
        if (probed.kind === 'found') {
          return { ...probed.result, page, pageSize, search: info('author') };
        }
      }
    }

    // The index path: `$text` selects candidates, the regex clauses decide, the best rows are
    // ranked in process. Every free-text search takes it when it can -- a lone word included,
    // matched as a whole word with its inflections the way PubMed does. It falls through to the
    // scan below when the index is absent, the classification filter is cleared (the partial
    // index cannot serve that), every term is a `*` word-beginning search, or the words as typed
    // are simply not in the index -- see shouldFallBackFromText.
    let afterZero = false;
    if (this.textIndexAvailable && canUseTextIndex(filters)) {
      const text = await this.tryTextSearch(filters, sort, skip, pageSize, cacheKey, budget);
      if (text.kind === 'found') {
        return { ...text.result, page, pageSize, search: info('word') };
      }
      if (text.kind === 'timedOut') {
        // An indexed search that ran out of time is not one the scan will beat. It used to be
        // tried anyway, a second full budget spent to reach the same answer.
        return {
          items: [],
          ...text.count,
          page,
          pageSize,
          timedOut: true,
          search: info('word'),
        };
      }
      if (text.kind === 'zero') {
        // "Silvio C.E. Tosatto": nothing as typed, because no given name is stored. Asked as a
        // name before anything slower is tried.
        const rescue = buildNameRescueFilter(filters);
        if (rescue) {
          const named = await this.runTextPath(
            rescue,
            filters,
            sort,
            skip,
            pageSize,
            `${cacheKey}|name`,
            budget,
          );
          if (named.kind === 'found') {
            return { ...named.result, page, pageSize, search: info('author') };
          }
        }
        // The filters emptied a search whose words the index does know: that is the answer.
        // Scanning for word beginnings would spend the whole budget to confirm it (measured
        // 2026-12-06: a model family filter plus an author with no paper in it, 32s then a
        // "took too long").
        if (hasStructuredFilters(filters) && (await this.textAloneMatches(filters, budget))) {
          return { items: [], total: 0, totalRelation: 'eq', page, pageSize, search: info('word') };
        }
        afterZero = true;
      }
    }

    if (afterZero) {
      const scanned = await this.scanAfterZero(
        filter,
        cacheKey,
        sort,
        skip,
        pageSize,
        promoted,
        budget,
      );
      return { ...scanned, page, pageSize, search: info('prefix') };
    }

    const settled = await this.scan(
      filter,
      cacheKey,
      sort,
      skip,
      pageSize,
      promoted,
      budget,
      hasFreeText,
    );
    return {
      ...settled,
      page,
      pageSize,
      search: hasFreeText ? info('prefix') : undefined,
    };
  }

  /**
   * The path with no text index behind it: a filter-only search, a `*` search, a cleared
   * classification. The page and the count are separate queries and start together.
   *
   * The page is fetched in `_id` order, which is quick when matches are common (the first 25 turn
   * up early in the walk) and slow when they are rare: the walk covers the whole collection to
   * find them. Measured 2026-12-06, a filter value held by ONE record ran the full 5s and reported
   * a timeout, and a 2,020-record model family took 4.5s on page 40. The count has no such
   * dependence. So when the total is small -- known already, or known first -- the page is read
   * the other way (runSmallFetch), and whichever read finishes first is used. A total of zero
   * needs no page at all.
   */
  private async scan(
    filter: ReturnType<typeof buildMongoFilter>,
    cacheKey: string,
    sort: SortOrder,
    skip: number,
    limit: number,
    promoted: Promoted | undefined,
    budget: Budget,
    hasFreeText: boolean,
  ): Promise<Omit<SearchResult, 'page' | 'pageSize'>> {
    const isSmall = (total: number): boolean => total <= SMALL_RESULT && sort === 'relevance';
    const zero = { items: [], total: 0, totalRelation: 'eq' as const };

    const known = this.countService.peek(cacheKey);
    if (known === 0) return zero;
    if (known !== undefined && isSmall(known)) {
      const page = await this.fetchPage(filter, sort, skip, limit, budget, promoted, known);
      return this.reconcile(page, { total: known, totalRelation: 'eq' }, skip, limit, cacheKey);
    }

    const counting = this.countService.count(
      filter,
      cacheKey,
      hasFreeText ? this.searchBudgetMs : undefined,
    );
    const paging = this.fetchPage(filter, sort, skip, limit, budget, promoted);
    // The page may be left behind below; an outage must still not surface as an unhandled
    // rejection. Whoever awaits `paging` sees the error itself.
    paging.catch(() => undefined);

    const early = await Promise.race([counting, paging.then(() => undefined)]);
    if (early?.totalRelation === 'eq') {
      if (early.total === 0) return zero;
      if (isSmall(early.total)) {
        const small = this.fetchPage(filter, sort, skip, limit, budget, promoted, early.total);
        small.catch(() => undefined);
        return this.reconcile(await firstUsable(paging, small), early, skip, limit, cacheKey);
      }
    }

    return this.reconcile(await paging, await counting, skip, limit, cacheKey);
  }

  /**
   * Makes the page and the count tell one story. They are separate queries with separate limits,
   * and CountService reports "10,000+" when it cannot finish, so three contradictions were
   * reachable: a short first page beside "10,000+", an empty page beside it, and "took too long"
   * beside an exact zero. A first page that came back short IS the whole result, and an exact zero
   * is an answer whether or not the page fetch finished.
   */
  private reconcile(
    pageResult: { items: RecordDocument[]; timedOut?: boolean },
    count: CountResult,
    skip: number,
    limit: number,
    cacheKey: string,
  ): Omit<SearchResult, 'page' | 'pageSize'> {
    if (pageResult.timedOut) {
      if (count.totalRelation === 'eq' && count.total === 0) {
        return { items: [], total: 0, totalRelation: 'eq' };
      }
      return { items: [], ...count, timedOut: true };
    }
    if (skip === 0 && pageResult.items.length < limit) {
      if (count.totalRelation !== 'eq' || count.total !== pageResult.items.length) {
        this.countService.remember(cacheKey, pageResult.items.length);
      }
      return { items: pageResult.items, total: pageResult.items.length, totalRelation: 'eq' };
    }
    return { items: pageResult.items, ...count };
  }

  /**
   * Whether the free text, without the filters beside it, has whole-word hits on the index. The
   * count is the one an unfiltered search for the same words caches, so it is usually free.
   * False when it cannot be answered in time: the caller then scans, which is the old behaviour.
   */
  private async textAloneMatches(
    filters: ReturnType<typeof parseSearchParams>['filters'],
    budget: Budget,
  ): Promise<boolean> {
    const bare = textOnlyFilters(filters);
    const q = bare.q as string;
    const frequencies = await this.termFrequency.lookup(textSearchWords(q));
    const df: DocumentFrequency = (word) => frequencies.get(word);
    const textFilter = buildTextSearchFilter(bare, df);
    if (!textFilter) return false;
    const key = `${canonicalCacheKey(bare)}|text|${buildTextSearch(q, df)}`;
    const total = await this.countService.countExact(textFilter, key, budget.remaining());
    if (total !== undefined && total > 0) return true;

    // A name written with middle initials matches nothing as typed even unfiltered; what it
    // matches is its author reading.
    const rescue = buildNameRescueFilter(bare);
    if (!rescue) return false;
    const named = await this.countService.countExact(
      rescue,
      `${canonicalCacheKey(bare)}|name`,
      budget.remaining(),
    );
    return named !== undefined && named > 0;
  }

  /**
   * The word-beginning scan, run because the index knew none of the words as typed.
   *
   * Counted FIRST, where every other path counts beside the page fetch. This path is entered
   * knowing the likeliest answer is nothing, and proving nothing takes a pass over every positive
   * whichever query does it: the count, the promoted tier and the remainder each made that pass,
   * the last two walking the whole collection in `_id` order. One pass now answers the empty case,
   * and its zero is cached for the day. When there are matches, the total is known before the page
   * is fetched, which is what lets a small result be read in one pass too (runSmallFetch).
   */
  private async scanAfterZero(
    filter: ReturnType<typeof buildMongoFilter>,
    cacheKey: string,
    sort: SortOrder,
    skip: number,
    limit: number,
    promoted: Promoted | undefined,
    budget: Budget,
  ): Promise<Omit<SearchResult, 'page' | 'pageSize'>> {
    const total = await this.countService.countExact(filter, cacheKey, budget.remaining());
    if (total === 0) return { items: [], total: 0, totalRelation: 'eq' };
    if (total === undefined) return { items: [], total: 0, totalRelation: 'gte', timedOut: true };

    const pageResult = await this.fetchPage(filter, sort, skip, limit, budget, promoted, total);
    if (pageResult.timedOut) return { items: [], total, totalRelation: 'eq', timedOut: true };
    return { items: pageResult.items, total, totalRelation: 'eq' };
  }

  /**
   * The `$text` path. `zero` means the composite found nothing for the words as typed (see
   * shouldFallBackFromText); `unusable` that no `$text` query could be built for them.
   *
   * Which word selects the candidates depends on how common each is, measured on the index and
   * cached for the day (TermFrequencyService); see buildTextSearch for why one word beats them
   * all. The page fetch and the count run in parallel exactly as the regex path does, so a
   * fallback wastes one round trip rather than serialising two. That trade is deliberate: falling
   * back is rare, and making the common case serial to avoid it would be slower overall.
   */
  private async tryTextSearch(
    filters: ReturnType<typeof parseSearchParams>['filters'],
    sort: SortOrder,
    skip: number,
    limit: number,
    cacheKey: string,
    budget: Budget,
  ): Promise<TextOutcome> {
    const q = filters.q as string;
    const frequencies = await this.termFrequency.lookup(textSearchWords(q));
    const df: DocumentFrequency = (word) => frequencies.get(word);
    const textFilter = buildTextSearchFilter(filters, df);
    if (!textFilter) return { kind: 'unusable' };
    // The count, the page order and the ranked head all follow from the word chosen, so it is part
    // of the key: a cached total has to describe the candidate set the page was served from. The
    // regex path keeps its own key -- for a `*` search the two genuinely disagree.
    const key = `${cacheKey}|text|${buildTextSearch(q, df)}`;
    return this.runTextPath(textFilter, filters, sort, skip, limit, key, budget, q);
  }

  /**
   * Runs one `$text` query -- the composite above or the author probe. Both callers want the same
   * page/count pairing, the same time budget and the same timeout handling, so they share this
   * rather than each growing its own copy. `rankFor` is the query text to rank the best rows by;
   * the probe leaves it unset, its phrase match needing no help.
   */
  private async runTextPath(
    textFilter: FilterQuery<RecordDocument>,
    filters: ReturnType<typeof parseSearchParams>['filters'],
    sort: SortOrder,
    skip: number,
    limit: number,
    cacheKey: string,
    budget: Budget,
    rankFor?: string,
  ): Promise<TextOutcome> {
    // count() never rejects for a slow query: it degrades. So it is safe to leave it running
    // beside the fetch and read it afterwards, whichever way the fetch ends.
    const counting = this.countService.count(textFilter, cacheKey, budget.remaining());

    let items: RecordDocument[];
    try {
      items = await this.runTextFetch(textFilter, sort, skip, limit, budget, rankFor, cacheKey);
    } catch (err) {
      if (!isSearchTimeout(err)) throw err;
      this.logger.warn(`Text search exceeded its ${budget.totalMs}ms budget: ${String(err)}`);
      const count = await counting;
      if (count.totalRelation === 'eq' && shouldFallBackFromText(filters, count.total)) {
        return { kind: 'zero' };
      }
      return { kind: 'timedOut', count };
    }

    const result = this.reconcile({ items }, await counting, skip, limit, cacheKey);
    if (result.totalRelation === 'eq' && shouldFallBackFromText(filters, result.total)) {
      this.logger.debug(`Text search returned 0 for "${filters.q}"`);
      return { kind: 'zero' };
    }
    return { kind: 'found', result };
  }

  /**
   * Fetches one page from the text index.
   *
   * Uses the same project -> sort -> skip/limit -> re-fetch-by-_id shape runFetch already uses for
   * year and citation sorts, for the same two reasons: it carries `allowDiskUse` (MongoDB 4.2's
   * find().sort() has none and a 32MB in-memory sort ceiling, which a textScore sort over tens of
   * thousands of full documents would hit), and it sorts a few dozen bytes per document instead of
   * ~3.5KB. Measured on the probe, the aggregation also just is faster than find().sort() at every
   * depth tried: 284ms vs 399ms at skip 0, 200ms vs 886ms at skip 2,000.
   *
   * 'relevance' is textScore -- the index's own field weights (title 10, authors 5, abstract 1) --
   * with the best RERANK_DEPTH rows re-ordered in process when there is a query to rank them by
   * (runRankedFetch). The _id tiebreak keeps paging stable across equal scores.
   */
  private async runTextFetch(
    filter: ReturnType<typeof buildMongoFilter>,
    sort: SortOrder,
    skip: number,
    limit: number,
    budget: Budget,
    rankFor?: string,
    cacheKey?: string,
  ): Promise<RecordDocument[]> {
    if (sort === 'relevance' && rankFor !== undefined && skip < RERANK_DEPTH) {
      return this.runRankedFetch(filter, rankFor, skip, limit, budget, cacheKey);
    }

    const sortSpec: Record<string, 1 | -1> =
      sort === 'relevance' ? { score: -1, _id: 1 } : { ...buildSortSpec(sort) };

    const idRows = await this.model
      .aggregate<{ _id: string }>([
        { $match: filter },
        {
          $project: {
            _id: 1,
            score: { $meta: 'textScore' },
            'publication_metadata.year': 1,
            'publication_metadata.citation_count': 1,
          },
        },
        { $sort: sortSpec },
        { $skip: skip },
        { $limit: limit },
      ])
      .option({ maxTimeMS: budget.remaining(), allowDiskUse: true })
      .exec();

    return this.fetchByIds(
      idRows.map((row) => row._id),
      budget,
    );
  }

  /**
   * A page from the first RERANK_DEPTH rows by textScore, re-ordered by rankTextCandidates: title
   * hits first, then the rest. The projection carries the title and the citation count the ranking
   * reads -- ~40KB for 200 rows, and the sort costs the same as for 25.
   *
   * Let R be those rows in ranked order. A page inside R is a slice of it; a page that straddles
   * its end takes the remainder from the raw textScore order, past the depth. Because R is a
   * permutation of the raw top rows and the raw order is fixed for a fixed `$search`, every page is
   * a slice of one fixed sequence: nothing repeats, nothing is skipped.
   */
  private async runRankedFetch(
    filter: ReturnType<typeof buildMongoFilter>,
    q: string,
    skip: number,
    limit: number,
    budget: Budget,
    cacheKey?: string,
  ): Promise<RecordDocument[]> {
    let head = cacheKey !== undefined ? this.rankedHeads.get(cacheKey) : undefined;
    if (!head) {
      head = await this.model
        .aggregate<TextCandidate>([
          { $match: filter },
          {
            $project: {
              _id: 1,
              score: { $meta: 'textScore' },
              'publication_metadata.title': 1,
              'publication_metadata.citation_count': 1,
            },
          },
          { $sort: { score: -1, _id: 1 } },
          { $limit: RERANK_DEPTH },
        ])
        .option({ maxTimeMS: budget.remaining(), allowDiskUse: true })
        .exec();
      if (cacheKey !== undefined) this.rankedHeads.set(cacheKey, head);
    }

    const ids = rankTextCandidates(head, q).slice(skip, skip + limit);

    if (ids.length < limit && head.length === RERANK_DEPTH) {
      const tail = await this.model
        .aggregate<{ _id: string }>([
          { $match: filter },
          { $project: { _id: 1, score: { $meta: 'textScore' } } },
          { $sort: { score: -1, _id: 1 } },
          { $skip: RERANK_DEPTH },
          { $limit: limit - ids.length },
        ])
        .option({ maxTimeMS: budget.remaining(), allowDiskUse: true })
        .exec();
      ids.push(...tail.map((row) => row._id));
    }

    return this.fetchByIds(ids, budget);
  }

  /** The records an identifier resolves to, fetched whole and sliced for the page, or null for
   *  none. A timeout is logged and treated as a miss: the search behind it still runs. */
  private async findByIdentifier(
    filter: FilterQuery<RecordDocument>,
    skip: number,
    limit: number,
  ): Promise<Omit<SearchResult, 'page' | 'pageSize' | 'search'> | null> {
    try {
      // No sort on the query: ordering by _id made the planner walk the whole collection on the
      // _id index (4.2s measured) instead of the positives on class_year_id (~1s). Ordered here.
      const docs = await this.model
        .find(filter, PUBLIC_RECORD_PROJECTION)
        .limit(IDENTIFIER_LIMIT)
        .lean<RecordDocument[]>()
        .maxTimeMS(this.filterBudgetMs)
        .exec();
      if (!docs.length) return null;
      docs.sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));
      return { items: docs.slice(skip, skip + limit), total: docs.length, totalRelation: 'eq' };
    } catch (err) {
      if (!isSearchTimeout(err)) throw err;
      this.logger.warn(`Identifier lookup exceeded its budget; searching instead: ${String(err)}`);
      return null;
    }
  }

  async findByPid(pid: string): Promise<RecordDocument> {
    if (!UUID_PATTERN.test(pid)) {
      throw new BadRequestException('Invalid record id: expected a UUID');
    }
    const doc = await this.model
      .findById(pid, PUBLIC_RECORD_PROJECTION)
      .lean<RecordDocument>()
      .maxTimeMS(this.filterBudgetMs)
      .exec();
    if (!doc) throw new NotFoundException(`No record with id ${pid}`);
    return doc;
  }

  private async fetchPage(
    filter: ReturnType<typeof buildMongoFilter>,
    sort: SortOrder,
    skip: number,
    limit: number,
    budget: Budget,
    promoted?: Promoted,
    knownTotal?: number,
  ): Promise<{ items: RecordDocument[]; timedOut?: boolean }> {
    // The budget is the caller's: a free-text search gets a larger one than a filter-only one --
    // measured live against the MongoDB server: a rare author surname ("Tosatto") is a genuine
    // ~10s query on this path, well past the 5s filter-only budget. See configuration.ts.
    try {
      if (knownTotal !== undefined && knownTotal <= SMALL_RESULT && sort === 'relevance') {
        return { items: await this.runSmallFetch(filter, skip, limit, budget, promoted) };
      }
      return { items: await this.runFetch(filter, sort, skip, limit, budget, promoted) };
    } catch (err) {
      if (!isSearchTimeout(err)) throw err; // a real outage -- let MongoUnavailableFilter handle it
      this.logger.warn(
        `Search exceeded its ${budget.totalMs}ms budget and gave up rather than erroring the whole request: ${String(err)}`,
      );
      return { items: [], timedOut: true };
    }
  }

  /**
   * A page of a result known to be small, in exactly the order runPromotedFetch gives it.
   *
   * runPromotedFetch sorts by `_id` at the database, and a sorted find with few matches walks the
   * whole collection on the `_id` index to find them, negatives included, twice (the tier, then
   * the rest). With the total already known and small, every matching id can simply be read: an
   * UNSORTED find lets the planner use class_year_id and touch the positives only (the same
   * observation findByIdentifier records), the two reads run side by side, and the ordering --
   * promoted tier first, then the rest by `_id` -- is done here over at most SMALL_RESULT ids.
   */
  private async runSmallFetch(
    filter: ReturnType<typeof buildMongoFilter>,
    skip: number,
    limit: number,
    budget: Budget,
    promoted?: Promoted,
  ): Promise<RecordDocument[]> {
    const byId = (a: { _id: string }, b: { _id: string }): number =>
      a._id < b._id ? -1 : a._id > b._id ? 1 : 0;

    const [all, tier] = await Promise.all([
      this.model
        .find(filter, { _id: 1 })
        .limit(SMALL_RESULT)
        .lean<{ _id: string }[]>()
        .maxTimeMS(budget.remaining())
        .exec(),
      promoted?.filter
        ? this.model
            .find(promoted.filter, {
              _id: 1,
              'publication_metadata.title': 1,
            })
            .limit(SMALL_RESULT)
            .lean<PromotedRow[]>()
            .maxTimeMS(budget.remaining())
            .exec()
        : Promise.resolve([] as PromotedRow[]),
    ]);

    const promotedIds = promoted
      ? rankPromoted([...tier].sort(byId).slice(0, PROMOTE_CAP), promoted.q)
      : [];
    const inTier = new Set(promotedIds);
    const rest = [...all]
      .sort(byId)
      .map((row) => row._id)
      .filter((id) => !inTier.has(id));

    return this.fetchByIds([...promotedIds, ...rest].slice(skip, skip + limit), budget);
  }

  private async runFetch(
    filter: ReturnType<typeof buildMongoFilter>,
    sort: SortOrder,
    skip: number,
    limit: number,
    budget: Budget,
    promoted?: Promoted,
  ): Promise<RecordDocument[]> {
    // 'relevance' on this path sorts by _id -- a plain find().sort() is cheap and safe at any depth
    // within MAX_RESULT_WINDOW (measured: skip 300,000 took 2.85s with no sort-buffer error, vs.
    // year-sorted skip 9,000+ failing outright).
    if (sort === 'relevance') {
      if (promoted?.filter) {
        return this.runPromotedFetch(filter, promoted, skip, limit, budget);
      }
      return this.model
        .find(filter, PUBLIC_RECORD_PROJECTION)
        .sort(buildSortSpec(sort))
        .skip(skip)
        .limit(limit)
        .lean<RecordDocument[]>()
        .maxTimeMS(budget.remaining())
        .exec();
    }

    // Year/citation sorts: MongoDB 4.2's find().sort() has no allowDiskUse and a 32MB in-memory
    // sort ceiling -- confirmed failing past ~skip 9,000 on this collection.
    // The aggregation pipeline below sorts only the handful of
    // fields a non-_id sort might need (a few dozen bytes/doc instead of ~3.5KB), with
    // allowDiskUse as a second line of defence, then re-fetches the full documents by _id and
    // restores the sorted order in JS -- measured 1.6s vs. 5.4s for sorting full documents via
    // aggregation, and it never hits the find() ceiling. Projecting both year and citation_count
    // unconditionally (rather than branching on which sort is active) costs nothing measurable and
    // keeps this one pipeline shape valid for every non-'relevance' SortOrder, present and future.
    const sortSpec = buildSortSpec(sort);
    const idRows = await this.model
      .aggregate<{ _id: string }>([
        { $match: filter },
        {
          $project: {
            _id: 1,
            'publication_metadata.year': 1,
            'publication_metadata.citation_count': 1,
          },
        },
        { $sort: sortSpec },
        { $skip: skip },
        { $limit: limit },
      ])
      .option({ maxTimeMS: budget.remaining(), allowDiskUse: true })
      .exec();

    if (idRows.length === 0) return [];
    return this.fetchByIds(
      idRows.map((row) => row._id),
      budget,
    );
  }

  /**
   * Puts the promoted tier first, then the rest of the matches, without changing which documents
   * match or how many there are.
   *
   * Let P be the first PROMOTE_CAP ids of the promoted filter in `_id` order, reordered by
   * rankPromoted. Because the promoted filter is a strict subset of `filter`, the result is exactly
   * `P` followed by `filter \ P` in `_id` order -- one permutation of the same set. That is what
   * makes the total count still correct and pagination exact: every page is a slice of one fixed
   * sequence, so nothing repeats and nothing is skipped at a page boundary.
   *
   * Costs one extra query. The id+title projection keeps it cheap (see PROMOTE_CAP), and the
   * ranking itself is in-process over at most 100 rows. The two queries run in sequence and share
   * the request's budget: each gets what the one before left.
   */
  private async runPromotedFetch(
    filter: ReturnType<typeof buildMongoFilter>,
    promoted: Promoted,
    skip: number,
    limit: number,
    budget: Budget,
  ): Promise<RecordDocument[]> {
    // Projecting the title here is what lets rankPromoted work without a second round trip.
    const rows = await this.model
      .find(promoted.filter as ReturnType<typeof buildMongoFilter>, {
        _id: 1,
        'publication_metadata.title': 1,
      })
      .sort({ _id: 1 })
      .limit(PROMOTE_CAP)
      .lean<PromotedRow[]>()
      .maxTimeMS(budget.remaining())
      .exec();

    const promotedIds = rankPromoted(rows, promoted.q);
    const rest = { $and: [filter, { _id: { $nin: promotedIds } }] };

    // Past the promoted tier entirely: page straight into the remainder, offset by however many
    // promoted rows precede it.
    if (skip >= promotedIds.length) {
      return this.model
        .find(rest, PUBLIC_RECORD_PROJECTION)
        .sort({ _id: 1 })
        .skip(skip - promotedIds.length)
        .limit(limit)
        .lean<RecordDocument[]>()
        .maxTimeMS(budget.remaining())
        .exec();
    }

    const head = await this.fetchByIds(promotedIds.slice(skip, skip + limit), budget);
    if (head.length >= limit) return head;

    // The promoted tier ran out mid-page. Everything before this point in the sequence is promoted,
    // so the remainder starts from its own beginning -- no skip.
    const tail = await this.model
      .find(rest, PUBLIC_RECORD_PROJECTION)
      .sort({ _id: 1 })
      .limit(limit - head.length)
      .lean<RecordDocument[]>()
      .maxTimeMS(budget.remaining())
      .exec();

    return [...head, ...tail];
  }

  /** Fetches full documents for an ordered id list and restores that order -- `$in` does not
   *  preserve it. An `_id` lookup is always cheap. */
  private async fetchByIds(ids: string[], budget: Budget): Promise<RecordDocument[]> {
    if (ids.length === 0) return [];
    const docs = await this.model
      .find({ _id: { $in: ids } }, PUBLIC_RECORD_PROJECTION)
      .lean<RecordDocument[]>()
      .maxTimeMS(budget.remaining())
      .exec();
    const byId = new Map(docs.map((doc) => [doc._id, doc]));
    return ids.map((id) => byId.get(id)).filter((doc): doc is RecordDocument => doc !== undefined);
  }
}
