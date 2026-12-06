import { ConfigService } from '@nestjs/config';
import { TermFrequencyService, TERM_FREQUENCY_CACHE_ENTRIES } from './term-frequency.service';
import { AppConfig } from '../config/configuration';

function fakeModel(exec: jest.Mock<Promise<number>, []>) {
  return {
    countDocuments: jest.fn(() => ({ maxTimeMS: jest.fn().mockReturnValue({ exec }) })),
  };
}

const fakeConfig = {
  get: jest.fn().mockReturnValue(20_000),
} as unknown as ConfigService<AppConfig, true>;

describe('TermFrequencyService', () => {
  it('counts each distinct word once, on the index, scoped to the positives', async () => {
    const exec = jest
      .fn<Promise<number>, []>()
      .mockResolvedValueOnce(66)
      .mockResolvedValueOnce(44_261);
    const model = fakeModel(exec);
    const service = new TermFrequencyService(model as never, fakeConfig);

    const df = await service.lookup(['dome', 'cell', 'dome']);

    expect(df.get('dome')).toBe(66);
    expect(df.get('cell')).toBe(44_261);
    expect(model.countDocuments).toHaveBeenCalledTimes(2);
    // The partial index demands the positives predicate on every $text query, this one included.
    expect(model.countDocuments).toHaveBeenCalledWith({
      'llm_classification.classification': 'positive',
      $text: { $search: 'dome' },
    });
  });

  it('serves a repeated word from cache', async () => {
    const exec = jest.fn<Promise<number>, []>().mockResolvedValue(66);
    const model = fakeModel(exec);
    const service = new TermFrequencyService(model as never, fakeConfig);

    await service.lookup(['dome']);
    await service.lookup(['dome']);

    expect(model.countDocuments).toHaveBeenCalledTimes(1);
  });

  it('records a failed lookup as infinitely common, once, and never throws', async () => {
    const exec = jest.fn<Promise<number>, []>().mockRejectedValue(new Error('IndexNotFound'));
    const model = fakeModel(exec);
    const service = new TermFrequencyService(model as never, fakeConfig);

    const first = await service.lookup(['dome']);
    await service.lookup(['dome']);

    expect(first.get('dome')).toBe(Number.POSITIVE_INFINITY);
    expect(model.countDocuments).toHaveBeenCalledTimes(1);
  });

  it('applies the free-text budget', async () => {
    const exec = jest.fn<Promise<number>, []>().mockResolvedValue(1);
    const model = fakeModel(exec);
    const service = new TermFrequencyService(model as never, fakeConfig);

    await service.lookup(['dome']);

    const query = model.countDocuments.mock.results[0].value as { maxTimeMS: jest.Mock };
    expect(query.maxTimeMS).toHaveBeenCalledWith(20_000);
  });
});

describe('TermFrequencyService cache bound', () => {
  it('keeps at most TERM_FREQUENCY_CACHE_ENTRIES words, dropping the oldest', async () => {
    const exec = jest.fn<Promise<number>, []>().mockResolvedValue(3);
    const model = fakeModel(exec);
    const service = new TermFrequencyService(model as never, fakeConfig);

    const words = Array.from({ length: TERM_FREQUENCY_CACHE_ENTRIES + 1 }, (_, i) => `w${i}`);
    for (let i = 0; i < words.length; i += 1000) await service.lookup(words.slice(i, i + 1000));
    const calls = model.countDocuments.mock.calls.length;
    expect(calls).toBe(words.length);

    await service.lookup([words[words.length - 1]]);
    expect(model.countDocuments).toHaveBeenCalledTimes(calls); // newest: still cached

    await service.lookup([words[0]]);
    expect(model.countDocuments).toHaveBeenCalledTimes(calls + 1); // oldest: evicted, counted again
  });
});
