import { ConfigService } from '@nestjs/config';
import { mongo } from 'mongoose';
import { CountService, COUNT_CACHE_ENTRIES } from './count.service';
import { AppConfig } from '../config/configuration';

/** Builds a fake Mongoose Model exposing just the fluent chains CountService calls. `exec` is a
 *  plain jest.fn() returning a Promise (never an `async () => {}` body with no `await` inside it,
 *  which trips @typescript-eslint/require-await) so tests configure sequential resolve/reject
 *  behaviour with mockResolvedValueOnce/mockRejectedValueOnce instead. */
function fakeModel(opts: { estimated?: number; exec: jest.Mock<Promise<number>, []> }) {
  const inner = { exec: opts.exec };
  return {
    estimatedDocumentCount: jest.fn().mockResolvedValue(opts.estimated ?? 0),
    countDocuments: jest.fn(() => ({
      maxTimeMS: jest.fn().mockReturnValue(inner),
      limit: jest.fn().mockReturnValue({ maxTimeMS: jest.fn().mockReturnValue(inner) }),
    })),
  };
}

const fakeConfig = {
  get: jest.fn().mockReturnValue(5000),
} as unknown as ConfigService<AppConfig, true>;

describe('CountService', () => {
  it('uses the free estimatedDocumentCount for an empty filter, never countDocuments', async () => {
    const exec = jest.fn<Promise<number>, []>().mockResolvedValue(0);
    const model = fakeModel({ estimated: 827_061, exec });
    const service = new CountService(model as never, fakeConfig);

    const result = await service.count({}, 'key');

    expect(result).toEqual({ total: 827_061, totalRelation: 'eq' });
    expect(model.estimatedDocumentCount).toHaveBeenCalled();
    expect(model.countDocuments).not.toHaveBeenCalled();
  });

  it('returns an exact count and caches it on a cache miss', async () => {
    const exec = jest.fn<Promise<number>, []>().mockResolvedValue(355_558);
    const model = fakeModel({ exec });
    const service = new CountService(model as never, fakeConfig);

    const result = await service.count({ x: 1 }, 'key-a');

    expect(result).toEqual({ total: 355_558, totalRelation: 'eq' });
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('serves a second identical query from cache without calling countDocuments again', async () => {
    const exec = jest.fn<Promise<number>, []>().mockResolvedValue(355_558);
    const model = fakeModel({ exec });
    const service = new CountService(model as never, fakeConfig);

    await service.count({ x: 1 }, 'key-a');
    await service.count({ x: 1 }, 'key-a');

    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('falls back to a bounded count reported as gte when the exact count throws (e.g. maxTimeMS)', async () => {
    const exec = jest
      .fn<Promise<number>, []>()
      .mockRejectedValueOnce(new Error('MongoServerError: operation exceeded time limit'))
      .mockResolvedValueOnce(10_000);
    const model = fakeModel({ exec });
    const service = new CountService(model as never, fakeConfig);

    const result = await service.count({ x: 1 }, 'key-b');

    expect(result).toEqual({ total: 10_000, totalRelation: 'gte' });
  });

  it('reports eq on the bounded fallback if the true count is under the bound', async () => {
    const exec = jest
      .fn<Promise<number>, []>()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(42);
    const model = fakeModel({ exec });
    const service = new CountService(model as never, fakeConfig);

    const result = await service.count({ x: 1 }, 'key-c');

    expect(result).toEqual({ total: 42, totalRelation: 'eq' });
  });

  it('does not cache a bounded fallback result (it is a lower bound, not a real count)', async () => {
    const exec = jest
      .fn<Promise<number>, []>()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(10_000)
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(10_000);
    const model = fakeModel({ exec });
    const service = new CountService(model as never, fakeConfig);

    await service.count({ x: 1 }, 'key-d');
    await service.count({ x: 1 }, 'key-d');

    // Every call re-threw on its first attempt -- if the fallback had been cached, the second
    // call's exec would only fire once (cache hit) instead of twice (fresh miss + fallback again).
    expect(exec).toHaveBeenCalledTimes(4);
  });

  it('degrades to a gte-bound estimate, without throwing, when even the bounded fallback fails', async () => {
    // Reproduces a real failure seen live against the MongoDB server: a rare free-text term's bounded count
    // can ALSO time out, since it still has to scan nearly the whole un-indexed collection to
    // confirm there's no 10,000th match. The search response must stay usable (a real page of
    // results with an honestly-uncertain total), not throw and take the whole request down.
    const exec = jest
      .fn<Promise<number>, []>()
      .mockRejectedValueOnce(new Error('MaxTimeMSExpired'))
      .mockRejectedValueOnce(new Error('MaxTimeMSExpired'));
    const model = fakeModel({ exec });
    const service = new CountService(model as never, fakeConfig);

    const result = await service.count({ q: 'rare-term' }, 'key-f');

    expect(result).toEqual({ total: 10_000, totalRelation: 'gte' });
  });

  it('does not cache the degraded gte-bound estimate either', async () => {
    const exec = jest.fn<Promise<number>, []>().mockRejectedValue(new Error('MaxTimeMSExpired'));
    const model = fakeModel({ exec });
    const service = new CountService(model as never, fakeConfig);

    await service.count({ q: 'rare-term' }, 'key-g');
    await service.count({ q: 'rare-term' }, 'key-g');

    // 2 calls x 2 attempts (exact + fallback) each = 4, not 2 -- a cache hit would have stopped
    // the second call after zero exec() calls.
    expect(exec).toHaveBeenCalledTimes(4);
  });

  it('warm() swallows a failure rather than throwing, since it is only a boot-time optimisation', async () => {
    const exec = jest.fn<Promise<number>, []>().mockRejectedValue(new Error('down'));
    const model = fakeModel({ exec });
    const service = new CountService(model as never, fakeConfig);

    await expect(service.warm({ x: 1 }, 'key-e')).resolves.toBeUndefined();
  });
});

describe('CountService budgets', () => {
  it("uses the caller's budget for the exact count and the ordinary one for the bounded fallback", async () => {
    const exec = jest
      .fn<Promise<number>, []>()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(10_000);
    const model = fakeModel({ exec });
    const service = new CountService(model as never, fakeConfig);

    await service.count({ x: 1 }, 'key-h', 20_000);

    const exact = model.countDocuments.mock.results[0].value as { maxTimeMS: jest.Mock };
    expect(exact.maxTimeMS).toHaveBeenCalledWith(20_000);
    const bounded = model.countDocuments.mock.results[1].value as { limit: jest.Mock };
    const limited = bounded.limit.mock.results[0].value as { maxTimeMS: jest.Mock };
    expect(limited.maxTimeMS).toHaveBeenCalledWith(5000);
  });

  it('uses the configured budget when the caller gives none', async () => {
    const exec = jest.fn<Promise<number>, []>().mockResolvedValue(1);
    const model = fakeModel({ exec });
    const service = new CountService(model as never, fakeConfig);

    await service.count({ x: 1 }, 'key-i');

    const exact = model.countDocuments.mock.results[0].value as { maxTimeMS: jest.Mock };
    expect(exact.maxTimeMS).toHaveBeenCalledWith(5000);
  });
});

describe('CountService.countExact', () => {
  const timeLimit = () =>
    new mongo.MongoServerError({ message: 'operation exceeded time limit', code: 50 });

  it('returns the exact number and shares the cache with count()', async () => {
    const exec = jest.fn<Promise<number>, []>().mockResolvedValue(0);
    const model = fakeModel({ exec });
    const service = new CountService(model as never, fakeConfig);

    expect(await service.countExact({ x: 1 }, 'k', 1000)).toBe(0);
    expect(await service.count({ x: 1 }, 'k')).toEqual({ total: 0, totalRelation: 'eq' });
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('answers undefined, never a stand-in number, when the count runs out of time', async () => {
    const exec = jest.fn<Promise<number>, []>().mockRejectedValue(timeLimit());
    const service = new CountService(fakeModel({ exec }) as never, fakeConfig);

    expect(await service.countExact({ x: 1 }, 'k', 1000)).toBeUndefined();
    expect(exec).toHaveBeenCalledTimes(1); // no bounded second attempt
  });

  it('lets an outage through', async () => {
    const down = new Error('buffering timed out');
    const exec = jest.fn<Promise<number>, []>().mockRejectedValue(down);
    const service = new CountService(fakeModel({ exec }) as never, fakeConfig);

    await expect(service.countExact({ x: 1 }, 'k', 1000)).rejects.toBe(down);
  });

  it('remembers a total proved by the page itself', async () => {
    const exec = jest.fn<Promise<number>, []>().mockResolvedValue(99);
    const service = new CountService(fakeModel({ exec }) as never, fakeConfig);

    service.remember('k', 3);
    expect(await service.count({ x: 1 }, 'k')).toEqual({ total: 3, totalRelation: 'eq' });
    expect(exec).not.toHaveBeenCalled();
  });
});

describe('CountService cache bound', () => {
  it('keeps at most COUNT_CACHE_ENTRIES counts, dropping the oldest', async () => {
    const exec = jest.fn<Promise<number>, []>().mockResolvedValue(7);
    const model = fakeModel({ exec });
    const service = new CountService(model as never, fakeConfig);

    // One more distinct search than the cache holds: the first one is the one that goes.
    for (let i = 0; i <= COUNT_CACHE_ENTRIES; i++) {
      await service.count({ x: i }, `key-${i}`);
    }
    const calls = model.countDocuments.mock.calls.length;

    await service.count({ x: COUNT_CACHE_ENTRIES }, `key-${COUNT_CACHE_ENTRIES}`);
    expect(model.countDocuments).toHaveBeenCalledTimes(calls); // newest: still cached

    await service.count({ x: 0 }, 'key-0');
    expect(model.countDocuments).toHaveBeenCalledTimes(calls + 1); // oldest: evicted, counted again
  });
});
