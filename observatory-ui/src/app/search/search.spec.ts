import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { Search } from './search';

/** The box's 500ms debounce is real time here (no fake zone): a pause is a pause. */
const PAUSE_MS = 650;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Search box', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Search],
      providers: [provideRouter([{ path: '', component: Search }]), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
  });

  function setup() {
    const fixture = TestBed.createComponent(Search);
    fixture.detectChanges();
    const input = (fixture.nativeElement as HTMLElement).querySelector('input#q') as HTMLInputElement;
    const router = TestBed.inject(Router);
    const urlQ = () => router.parseUrl(router.url).queryParams['q'] as string | undefined;
    return { fixture, input, router, urlQ };
  }

  function type(input: HTMLInputElement, text: string): void {
    input.value = text;
    input.dispatchEvent(new Event('input'));
  }

  async function settle(fixture: { detectChanges(): void; whenStable(): Promise<unknown> }): Promise<void> {
    await sleep(PAUSE_MS);
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('keeps a trailing space through the debounce, so the next word does not run on', async () => {
    const { fixture, input, urlQ } = setup();

    type(input, 'random ');
    await settle(fixture);

    expect(urlQ()).toBe('random');
    // The URL trims; the box must not, or "forest" lands as "randomforest".
    expect(input.value).toBe('random ');

    type(input, 'random forest');
    await settle(fixture);

    expect(urlQ()).toBe('random forest');
    expect(input.value).toBe('random forest');
  });

  it('does not navigate when a pause leaves the trimmed text equal to the URL', async () => {
    const { fixture, input, router, urlQ } = setup();
    type(input, 'dome');
    await settle(fixture);
    expect(urlQ()).toBe('dome');
    const spy = vi.spyOn(router, 'navigate');

    type(input, 'dome ');
    await settle(fixture);

    expect(spy).not.toHaveBeenCalled();
    expect(input.value).toBe('dome ');
  });

  it('rewrites the box when the URL changes behind it (back/forward, a shared link)', async () => {
    const { fixture, input, router } = setup();

    await router.navigate([], { queryParams: { q: 'alphafold' } });
    await settle(fixture);

    expect(input.value).toBe('alphafold');
  });

  it('empties the box on "Clear all" and does not re-run the cleared search afterwards', async () => {
    const { fixture, input, urlQ } = setup();
    type(input, 'dome');
    await settle(fixture);
    expect(urlQ()).toBe('dome');

    // Typed but not yet debounced when Clear all is pressed.
    type(input, 'dome copilot');
    fixture.componentInstance.clearAll();
    await settle(fixture);

    expect(urlQ()).toBeUndefined();
    expect(input.value).toBe('');
    await settle(fixture);
    expect(urlQ()).toBeUndefined();
  });

  it('searches the same text again after it was cleared', async () => {
    const { fixture, input, urlQ } = setup();
    type(input, 'dome');
    await settle(fixture);
    fixture.componentInstance.clearAll();
    await settle(fixture);
    expect(urlQ()).toBeUndefined();

    type(input, 'dome');
    await settle(fixture);

    expect(urlQ()).toBe('dome');
  });
});

describe('Search tips', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Search],
      providers: [provideRouter([{ path: '', component: Search }]), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
  });

  function tips(): HTMLDetailsElement {
    const fixture = TestBed.createComponent(Search);
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector('details.search-tips') as HTMLDetailsElement;
  }

  it('starts closed, so the rules do not take over the header on every visit', () => {
    const details = tips();
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
  });

  it('links to the searching group of the Support FAQ', () => {
    const link = Array.from(tips().querySelectorAll('a')).find((a) => a.textContent?.includes('FAQ'));
    expect(link?.getAttribute('href')).toBe('/about/support#faq-searching');
  });
});

/**
 * One state at a time. On 2026-12-06 a timed-out search showed "No results", "These results have
 * words that begin with it" and "This search took too long" together, with a button that did
 * nothing. Each test answers /api/records by hand and reads what the page then shows.
 */
describe('Search result states', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Search],
      providers: [provideRouter([{ path: '', component: Search }]), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
  });

  const base = { items: [], total: 0, totalRelation: 'eq', page: 1, pageSize: 25 };
  const record = {
    _id: 'a',
    identifiers: { pmid: '1', pmcid: null, doi: null },
    publication_metadata: { title: 'DOME Copilot', authors: 'Farrell G', abstract: '', journal: 'J', year: 2026 },
    source: { access: { open_access: true, fulltext_available: true, license: '' } },
    content_filters: {},
    llm_classification: { classification: 'positive' },
  };

  async function open(queryParams: Record<string, string>) {
    const fixture = TestBed.createComponent(Search);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    await TestBed.inject(Router).navigate([], { queryParams });
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const pending = () => http.match((req) => req.url === '/api/records');
    const answer = async (body: object, opts?: { status: number; statusText: string }) => {
      const requests = pending();
      const last = requests[requests.length - 1];
      if (opts) last.flush(body, opts);
      else last.flush(body);
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const text = (selector: string) => el.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
    const buttons = () => Array.from(el.querySelectorAll('.state button')).map((b) => b.textContent?.trim());
    return { fixture, el, pending, answer, text, buttons };
  }

  it('shows only the timeout for a search that ran out of time', async () => {
    const page = await open({ q: 'silvio c.e. tosatto' });
    await page.answer({ ...base, timedOut: true, search: { matched: 'prefix', expansions: [] } });

    expect(page.text('.state.timeout h2')).toBe('This search took too long');
    expect(page.text('.result-count')).toBe('Search did not finish');
    expect(page.el.querySelector('.match-note')).toBeNull();
    expect(page.el.querySelector('.state.empty')).toBeNull();
    // No filters are applied, so there is nothing to clear: the one action is to try again.
    expect(page.buttons()).toEqual(['Try again']);
  });

  it('offers to clear the filters only when there are some, and there is text to keep', async () => {
    const withBoth = await open({ q: 'dome', fam: 'deep learning' });
    await withBoth.answer({ ...base, timedOut: true, search: { matched: 'prefix', expansions: [] } });
    expect(withBoth.buttons()).toEqual(['Try again', 'Clear the filters, keep the search']);
  });

  it('words a filter-only timeout without a search to keep', async () => {
    const page = await open({ fam: 'deep learning' });
    await page.answer({ ...base, total: 10000, totalRelation: 'gte', timedOut: true });

    expect(page.text('.state.timeout p')).toContain('add a search word or another filter');
    expect(page.text('.result-count')).toBe('Search did not finish');
    expect(page.buttons()).toEqual(['Try again']);
  });

  it('runs the same search again on "Try again"', async () => {
    const page = await open({ q: 'dome' });
    await page.answer({ ...base, timedOut: true, search: { matched: 'word', expansions: [] } });

    (page.el.querySelector('.state.timeout button') as HTMLButtonElement).click();
    page.fixture.detectChanges();
    expect(page.text('.result-count')).toContain('Searching');

    await page.answer({ ...base, items: [record], total: 1, search: { matched: 'word', expansions: [] } });
    expect(page.el.querySelector('.state.timeout')).toBeNull();
    expect(page.text('.result-count')).toContain('1–1 of 1');
  });

  it('runs it again when Search is pressed on the same text after a timeout', async () => {
    const page = await open({ q: 'dome' });
    await page.answer({ ...base, timedOut: true, search: { matched: 'word', expansions: [] } });

    page.fixture.componentInstance.searchNow('dome');

    expect(page.pending().length).toBe(1);
  });

  it('shows an empty result as empty, with no note about how it matched', async () => {
    const page = await open({ q: 'zzqxv' });
    await page.answer({ ...base, search: { matched: 'prefix', expansions: [] } });

    expect(page.text('.result-count')).toBe('No results');
    expect(page.text('.state.empty h2')).toContain('Nothing matched');
    expect(page.el.querySelector('.match-note')).toBeNull();
    expect(page.el.querySelector('.state.timeout')).toBeNull();
  });

  it('keeps the word-beginnings note for results that were matched that way', async () => {
    const page = await open({ q: 'bioinform' });
    await page.answer({ ...base, items: [record], total: 1, search: { matched: 'prefix', expansions: [] } });

    expect(page.text('.match-note')).toContain('words that begin with it');
  });

  it('tells a busy service from an unreachable database, and can retry either', async () => {
    const page = await open({ q: 'dome' });
    await page.answer(
      { statusCode: 503, message: 'The service is busy. Retry in a few seconds.' },
      { status: 503, statusText: 'Service Unavailable' },
    );

    expect(page.text('.state.error p')).toContain('busy');
    expect(page.text('.result-count')).toBe('Search unavailable');
    expect(page.el.querySelector('.state.empty')).toBeNull();

    (page.el.querySelector('.state.error button') as HTMLButtonElement).click();
    await page.answer(
      { statusCode: 503, message: 'Database temporarily unavailable' },
      { status: 503, statusText: 'Service Unavailable' },
    );
    expect(page.text('.state.error p')).toContain('database is not responding');
  });

  it('shows a cleared classification as a filter that can be removed', async () => {
    const page = await open({ q: 'dome', class: '' });
    await page.answer({ ...base, items: [record], total: 1, search: { matched: 'prefix', expansions: [] } });

    const chip = Array.from(page.el.querySelectorAll('.chip')).find((c) => c.textContent?.includes('All screened records'));
    expect(chip).toBeDefined();
    expect(page.fixture.componentInstance.activeCount()).toBe(1);
  });
});

