import { Component, computed, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, Subject, catchError, debounceTime, distinctUntilChanged, of, switchMap } from 'rxjs';

/**
 * Searchable multi-select for the high-cardinality facets.
 *
 * Two modes, chosen by whether `searchFn` is set:
 *  - **Local** (the default): filters the static `options` list client-side. Used for the
 *    vocabulary-driven facets (EDAM tier 2/3) -- small, fixed lists that never need a
 *    network round trip.
 *  - **Remote**: `searchFn` is called (debounced 250ms, cancelling any in-flight request via
 *    switchMap) instead of filtering `options`. Used for journal, MeSH headings and model type -- corpus-wide
 *    cardinalities in the tens of thousands, served from observatory-ws's /api/facets/:field
 *    in-memory boot cache rather than shipped to the browser as a static list.
 *  - **Both**, when a remote facet also has `options` (model type: the vocabulary's main types).
 *    The empty box lists every option, scrolling, so the main types can be browsed. Typing shows
 *    the options that match first, then the rest of the corpus's matches from `searchFn`. Asking
 *    the server for an empty query would only return the first values in alphabetical order.
 *
 * `maxSelections` enforces the vocabularies' own `max_tags` caps (tier1 1, tier2 2, tier3 3,
 * paradigm 2, family 3) so the UI can't produce a filter combination the enrichment vocabulary
 * would never emit.
 */
/** Options shown at once in the dropdown; typing narrows the rest. */
const VISIBLE_OPTIONS = 20;

/** The options that start with what was typed, then those with a word that starts with it, then
 *  the rest, each group in its own order. The same order the server gives its answers. */
function rankLocal(options: string[], q: string): string[] {
  const rank = (o: string): number => {
    const lower = o.toLowerCase();
    if (lower.startsWith(q)) return 0;
    return lower.split(/[\s(\[-]+/).some((word) => word.startsWith(q)) ? 1 : 2;
  };
  return options
    .map((o, i) => ({ o, i, r: rank(o) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.o);
}

@Component({
  selector: 'app-facet-typeahead',
  imports: [],
  templateUrl: './facet-typeahead.html',
  styleUrl: './facet-typeahead.scss',
})
export class FacetTypeahead {
  readonly label = input.required<string>();
  readonly options = input<string[]>([]);
  readonly selected = input<string[]>([]);
  readonly placeholder = input<string>('Type to search…');
  /** Undefined means unlimited. */
  readonly maxSelections = input<number | undefined>(undefined);
  /** When set, the label renders as an external link to this URL instead of plain text --
   *  currently only MeSH headings uses this, linking to the NLM MeSH browser. Left unset for
   *  every other facet, which have no equivalent external home to point at. */
  readonly labelHref = input<string | null>(null);
  /** Set for the remote-search facets (journal, MeSH); left null for local, vocabulary-backed
   *  ones. See the class doc above. */
  readonly searchFn = input<((q: string) => Observable<string[]>) | null>(null);
  /** Optional display-only transform for option/chip labels (e.g. model type's title-casing in
   *  facet-labels.ts). Matching, adding and removing selections all keep comparing the raw
   *  option string -- only what's rendered changes. Defaults to the identity function so every
   *  other facet is unaffected. */
  readonly displayFn = input<(value: string) => string>((value) => value);

  readonly selectionChange = output<string[]>();

  readonly query = signal('');
  readonly open = signal(false);
  private readonly remoteMatches = signal<string[]>([]);
  private readonly query$ = new Subject<string>();

  readonly atLimit = computed(() => {
    const max = this.maxSelections();
    return max !== undefined && this.selected().length >= max;
  });

  /** Every local option that matches what has been typed, before the list is cut to its
   *  visible length -- so the list can say when there are more than it shows. */
  private readonly allMatches = computed(() => {
    const chosen = new Set(this.selected());
    const q = this.query().trim().toLowerCase();
    const local = this.options().filter((o) => !chosen.has(o) && (q === '' || o.toLowerCase().includes(q)));
    if (!this.searchFn()) return local;
    if (q === '') return this.options().length ? local : this.remoteMatches().filter((o) => !chosen.has(o));
    // The options that match, best first, then whatever else the corpus holds. The remote list is
    // filtered by the query too, so an answer to an earlier keystroke never shows non-matches.
    const shown = new Set(local.map((o) => o.toLowerCase()));
    const rest = this.remoteMatches().filter(
      (o) => !chosen.has(o) && !shown.has(o.toLowerCase()) && o.toLowerCase().includes(q),
    );
    return [...rankLocal(local, q), ...rest];
  });

  /** Local mode is cut to its visible length. A remote facet shows its whole list, which scrolls:
   *  at most the options plus one page of server answers. */
  readonly matches = computed(() =>
    this.searchFn() ? this.allMatches() : this.allMatches().slice(0, VISIBLE_OPTIONS),
  );

  /** How many matching options the list is not showing; 0 when it shows them all. */
  readonly hiddenCount = computed(() =>
    this.searchFn() ? 0 : Math.max(0, this.allMatches().length - VISIBLE_OPTIONS),
  );

  constructor() {
    this.query$
      .pipe(
        debounceTime(250),
        distinctUntilChanged(),
        switchMap((q) => {
          const fn = this.searchFn();
          if (!fn) return of([] as string[]);
          return fn(q).pipe(catchError(() => of([] as string[])));
        }),
        takeUntilDestroyed(),
      )
      .subscribe((values) => this.remoteMatches.set(values));
  }

  add(option: string): void {
    if (this.atLimit()) return;
    this.selectionChange.emit([...this.selected(), option]);
    this.query.set('');
    this.open.set(false);
  }

  remove(option: string): void {
    this.selectionChange.emit(this.selected().filter((o) => o !== option));
  }

  onInput(value: string): void {
    this.query.set(value);
    this.open.set(true);
    if (this.searchFn()) this.query$.next(value);
  }

  onFocus(): void {
    this.open.set(true);
    // Remote mode has nothing to show until the first request resolves -- fire one for the
    // current (possibly empty) query so opening the list isn't just blank. Not needed when the
    // empty box lists its own options.
    if (this.searchFn() && (this.query().trim() || !this.options().length)) this.query$.next(this.query());
  }

  /** Blur closes the list, but only after a click on an option has had a chance to register. */
  onBlur(): void {
    setTimeout(() => this.open.set(false), 150);
  }
}
