import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, mongo } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { TtlCache } from '../common/ttl-cache';
import { RecordDocument } from './schemas/record.schema';
import { AppConfig } from '../config/configuration';

export interface CountResult {
  total: number;
  totalRelation: 'eq' | 'gte';
}

/** MongoServerError code 50: maxTimeMS ran out on a live server. Never true for an outage. */
export function isTimeLimitExpiry(err: unknown): boolean {
  return (
    err instanceof mongo.MongoServerError &&
    (err.code === 50 || err.codeName === 'MaxTimeMSExpired')
  );
}

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // the corpus changes only at a load, which ends with a restart
/** Each entry is a filter key (a few hundred bytes at most) and a number, so the cap holds the cache
 *  to a few MB however varied the searches. Without it the keys, which a client chooses, piled up
 *  for the whole day. */
export const COUNT_CACHE_ENTRIES = 20_000;
const BOUNDED_COUNT_LIMIT = 10_000;

/**
 * Counting is the expensive part of a search on the scan path -- measured 2026-09-01, before the
 * indexes: an unbounded countDocuments() on the default filter took 4.4s cold (192ms bounded to
 * 10k), vs. 724ms to fetch a page of results. The index path counts in well under a second.
 *
 * Strategy: empty filter -> free estimatedDocumentCount(); cache hit -> return cached; miss ->
 * try an exact count under a time budget; timeout -> fall back to a cheap bounded count reported
 * as `totalRelation: 'gte'` so callers can render "10,000+" rather than a wrong exact number.
 *
 * That bounded fallback is NOT reliably cheap, though -- confirmed live against the MongoDB server:
 * a `.limit(10000)` count can only stop early once it finds 10,000 matches, so for a *rare* free-
 * text term (e.g. "transformer", ~10,939 hits when measured on the 827k corpus -- barely over the
 * bound) it still has to scan nearly the entire un-indexed collection to confirm that, and can time
 * out too. If even the fallback fails, count() does NOT throw: it degrades to reporting the bound
 * itself (`total: BOUNDED_COUNT_LIMIT, totalRelation: 'gte'`) rather than failing the whole search
 * -- RecordsService.search() fetches the actual page and counts in parallel, and a slow/uncertain
 * count must never discard a page of results that was fetched successfully (fetching is fast
 * regardless of match density -- the same "transformer" query returns a page in well under a
 * second; only *counting* it is what's expensive here).
 */
@Injectable()
export class CountService {
  private readonly logger = new Logger(CountService.name);
  private readonly cache = new TtlCache<number>(CACHE_TTL_MS, COUNT_CACHE_ENTRIES);

  constructor(
    @InjectModel('Content') private readonly model: Model<RecordDocument>,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  /**
   * `maxTimeMs` is the exact count's budget. A free-text search passes its own (20s): the index
   * that serves its page serves its count, and a count that finishes in 0.6s ("svm", measured)
   * used to be reported as "10,000+" because it was held to the filter-only 5s. The bounded
   * fallback keeps the ordinary budget regardless, so a search never spends 40s counting.
   */
  async count(
    filter: FilterQuery<RecordDocument>,
    cacheKey: string,
    maxTimeMs?: number,
  ): Promise<CountResult> {
    if (Object.keys(filter).length === 0) {
      const total = await this.model.estimatedDocumentCount();
      return { total, totalRelation: 'eq' };
    }

    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) {
      return { total: cached, totalRelation: 'eq' };
    }

    const budget = this.config.get('mongo.maxTimeMs', { infer: true });
    try {
      const total = await this.model
        .countDocuments(filter)
        .maxTimeMS(maxTimeMs ?? budget)
        .exec();
      this.cache.set(cacheKey, total);
      return { total, totalRelation: 'eq' };
    } catch (err) {
      // Most likely a maxTimeMS timeout on a cold, un-indexed count -- fall back to a cheap
      // bounded count rather than surfacing a 500 for what is, from the caller's perspective, a
      // perfectly valid search that's merely slow to count exactly.
      this.logger.warn(
        `Exact count timed out or failed, falling back to bounded count: ${String(err)}`,
      );
      try {
        const total = await this.model
          .countDocuments(filter)
          .limit(BOUNDED_COUNT_LIMIT)
          .maxTimeMS(budget)
          .exec();
        return {
          total,
          totalRelation: total >= BOUNDED_COUNT_LIMIT ? 'gte' : 'eq',
        };
      } catch (fallbackErr) {
        // Even the bounded fallback can time out for a rare free-text term -- see this class's
        // header comment. Reporting the bound itself as a 'gte' lower estimate keeps the overall
        // search response usable (a page of real results, with an honestly-uncertain total)
        // instead of failing a request whose actual items were fetched just fine.
        this.logger.warn(
          `Bounded count also timed out or failed, reporting ${BOUNDED_COUNT_LIMIT}+ as a lower estimate: ${String(fallbackErr)}`,
        );
        return { total: BOUNDED_COUNT_LIMIT, totalRelation: 'gte' };
      }
    }
  }

  /**
   * An exact count or nothing: undefined when it did not finish inside `maxTimeMs`. For a caller
   * that has to DECIDE on the number -- is this search empty? -- where count()'s "10,000+" stand-in
   * would be read as a real answer. Shares count()'s cache, so a zero proved once is free for the
   * day. Only a server-side time-limit expiry is swallowed; an outage still throws.
   */
  async countExact(
    filter: FilterQuery<RecordDocument>,
    cacheKey: string,
    maxTimeMs: number,
  ): Promise<number | undefined> {
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) return cached;
    try {
      const total = await this.model.countDocuments(filter).maxTimeMS(maxTimeMs).exec();
      this.cache.set(cacheKey, total);
      return total;
    } catch (err) {
      if (!isTimeLimitExpiry(err)) throw err;
      this.logger.warn(`Exact count exceeded its ${maxTimeMs}ms budget: ${String(err)}`);
      return undefined;
    }
  }

  /** The exact total for this search if it is already known, without asking the database. */
  peek(cacheKey: string): number | undefined {
    return this.cache.get(cacheKey);
  }

  /** Records a total proved another way (a first page that came back short), so the next request
   *  for the same search does not count again. */
  remember(cacheKey: string, total: number): void {
    this.cache.set(cacheKey, total);
  }

  /** Warms the two counts every page load actually needs (empty filter is already free via
   *  estimatedDocumentCount, so it isn't worth warming) -- called once at boot from
   *  RecordsModule's onModuleInit, so the first real request never pays a cold count. */
  async warm(defaultFilter: FilterQuery<RecordDocument>, defaultCacheKey: string): Promise<void> {
    try {
      await this.count(defaultFilter, defaultCacheKey);
      this.logger.log('Warmed count cache for the default (class=positive) query');
    } catch (err) {
      this.logger.warn(`Count cache warm-up failed (non-fatal, will retry lazily): ${String(err)}`);
    }
  }
}
