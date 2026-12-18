import { TestBed } from '@angular/core/testing';
import { Observable, of } from 'rxjs';
import { vi } from 'vitest';
import { FacetTypeahead } from './facet-typeahead';

const MAIN_TYPES = ['random forest', 'support vector machine', 'convolutional neural network', 'U-Net'];
const CORPUS = ['random forest', 'random walk with restart', 'deep random forest', 'U-Net++', 'spiking neural P system'];

function setup(options: string[], search: ((q: string) => Observable<string[]>) | null) {
  const fixture = TestBed.createComponent(FacetTypeahead);
  fixture.componentRef.setInput('label', 'Model type');
  fixture.componentRef.setInput('options', options);
  fixture.componentRef.setInput('searchFn', search);
  return fixture.componentInstance;
}

/** A stand-in for /api/facets/model_type: substring matches over the corpus values. */
function corpusSearch(q: string): Observable<string[]> {
  return of(CORPUS.filter((v) => v.toLowerCase().includes(q.toLowerCase())));
}

describe('FacetTypeahead with both a fixed list and a server search', () => {
  afterEach(() => vi.useRealTimers());

  it('lists every main type when the box is empty, without asking the server', () => {
    const search = vi.fn(corpusSearch);
    const c = setup(MAIN_TYPES, search);
    c.onFocus();
    expect(c.matches()).toEqual(MAIN_TYPES);
    expect(search).not.toHaveBeenCalled();
  });

  it('shows matching main types first, then the rest of the corpus, without repeats', () => {
    vi.useFakeTimers();
    const c = setup(MAIN_TYPES, corpusSearch);
    c.onInput('random');
    vi.advanceTimersByTime(300);
    expect(c.matches()).toEqual(['random forest', 'random walk with restart', 'deep random forest']);
  });

  it('puts a main type that starts with the query before one that only contains it', () => {
    vi.useFakeTimers();
    const c = setup(['deep belief network', 'belief propagation'], () => of([]));
    c.onInput('belief');
    vi.advanceTimersByTime(300);
    expect(c.matches()).toEqual(['belief propagation', 'deep belief network']);
  });

  it('still asks the server when the box is empty and there is no fixed list', () => {
    const search = vi.fn(corpusSearch);
    const c = setup([], search);
    vi.useFakeTimers();
    c.onFocus();
    vi.advanceTimersByTime(300);
    expect(search).toHaveBeenCalledWith('');
    expect(c.matches()).toEqual(CORPUS);
  });
});
