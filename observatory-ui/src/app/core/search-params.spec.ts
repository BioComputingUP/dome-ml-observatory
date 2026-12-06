import {
  paramsToQuery,
  queryToParams,
  queryToHttpParams,
  activeFilterCount,
  isDefaultClassification,
  DEFAULT_PAGE_SIZE,
} from './search-params';
import { SearchQuery } from './records.service';

describe('search-params', () => {
  describe('data resources (dl)', () => {
    it('round-trips a repeatable, verbatim list', () => {
      expect(paramsToQuery({ dl: 'pdb' }).filters.dataResources).toEqual(['pdb']);
      expect(paramsToQuery({ dl: ['pdb', 'geo'] }).filters.dataResources).toEqual(['pdb', 'geo']);
      const query = paramsToQuery({ dl: ['pdb', 'geo'] });
      expect(queryToParams(query)['dl']).toEqual(['pdb', 'geo']);
      expect(queryToHttpParams(query).getAll('dl')).toEqual(['pdb', 'geo']);
      expect(activeFilterCount(query.filters)).toBe(1);
    });

    it('is omitted from the URL when unset', () => {
      expect(queryToParams(paramsToQuery({}))['dl']).toBeNull();
    });
  });

  describe('paramsToQuery', () => {
    it('applies the positive default when classification is absent entirely', () => {
      expect(paramsToQuery({}).filters.classification).toEqual(['positive']);
    });

    it('respects an explicitly cleared classification instead of snapping back to the default', () => {
      // This is the whole reason classificationParam emits '' rather than omitting the key:
      // a user who clears the chip must stay cleared on reload.
      expect(paramsToQuery({ class: '' }).filters.classification).toEqual([]);
    });

    it('parses an explicit classification list', () => {
      expect(paramsToQuery({ class: 'negative,undeterminable' }).filters.classification).toEqual([
        'negative',
        'undeterminable',
      ]);
    });

    it('drops classification values that are not real classifications', () => {
      expect(paramsToQuery({ class: 'positive,banana' }).filters.classification).toEqual(['positive']);
    });

    it('parses booleans, and treats anything else as unset', () => {
      expect(paramsToQuery({ oa: 'true' }).filters.openAccess).toBe(true);
      expect(paramsToQuery({ oa: 'false' }).filters.openAccess).toBe(false);
      expect(paramsToQuery({ oa: 'yes' }).filters.openAccess).toBeUndefined();
      expect(paramsToQuery({}).filters.openAccess).toBeUndefined();
    });

    it('parses a full year range, and tolerates open-ended ones', () => {
      expect(paramsToQuery({ year: '2020-2026' }).filters).toMatchObject({ yearMin: 2020, yearMax: 2026 });
      expect(paramsToQuery({ year: '2020-' }).filters).toMatchObject({ yearMin: 2020, yearMax: undefined });
      expect(paramsToQuery({ year: '-2026' }).filters).toMatchObject({ yearMin: undefined, yearMax: 2026 });
    });

    it('reads a repeated param as a multi-value list', () => {
      expect(paramsToQuery({ mesh: ['Humans', 'Algorithms', 'Male'] }).filters.meshHeadings).toEqual([
        'Humans',
        'Algorithms',
        'Male',
      ]);
    });

    it('keeps a comma INSIDE a value instead of splitting on it', () => {
      // The bug this encoding exists to fix: selecting this journal in the typeahead used to
      // produce ['Bioinformatics Advances (Oxford', 'England)'] and match nothing.
      expect(paramsToQuery({ jrnl: 'Bioinformatics Advances (Oxford, England)' }).filters.journal).toEqual([
        'Bioinformatics Advances (Oxford, England)',
      ]);
      // Same shape, via the EDAM domain vocabulary's own comma-bearing terms.
      expect(
        paramsToQuery({ d1: 'Allergy, clinical immunology and immunotherapeutics' }).filters.domainTier1,
      ).toEqual(['Allergy, clinical immunology and immunotherapeutics']);
    });

    it('treats an empty list param as unset rather than an empty array', () => {
      expect(paramsToQuery({ mesh: '' }).filters.meshHeadings).toBeUndefined();
      expect(paramsToQuery({ mesh: [' ', ''] }).filters.meshHeadings).toBeUndefined();
    });

    it('falls back to sensible defaults for junk sort and page values', () => {
      const q = paramsToQuery({ sort: 'sideways', page: '-4' });
      expect(q.sort).toBe('relevance');
      expect(q.page).toBe(1);
      expect(q.pageSize).toBe(DEFAULT_PAGE_SIZE);
    });

    it('ignores a whitespace-only free-text query', () => {
      expect(paramsToQuery({ q: '   ' }).q).toBeUndefined();
    });

    it('round-trips both citation sort values', () => {
      expect(paramsToQuery({ sort: 'citations_desc' }).sort).toBe('citations_desc');
      expect(paramsToQuery({ sort: 'citations_asc' }).sort).toBe('citations_asc');
    });
  });

  describe('queryToParams', () => {
    const base: SearchQuery = {
      filters: { classification: ['positive'] },
      sort: 'relevance',
      page: 1,
      pageSize: DEFAULT_PAGE_SIZE,
    };

    it('omits everything at its default, keeping a fresh search URL clean', () => {
      const params = queryToParams(base);
      expect(Object.values(params).every((v) => v === null)).toBe(true);
    });

    it('emits an empty classification when the user cleared it', () => {
      expect(queryToParams({ ...base, filters: { classification: [] } })['class']).toBe('');
    });

    it('serialises lists as arrays, which the router emits as a repeated key', () => {
      const params = queryToParams({ ...base, filters: { ...base.filters, modelFamily: ['deep learning', 'ensemble learning'] } });
      expect(params['fam']).toEqual(['deep learning', 'ensemble learning']);
    });

    it('serialises model use under `use`, keeping the comma inside a vocabulary label', () => {
      const params = queryToParams({ ...base, filters: { ...base.filters, modelUse: ['pretrained, applied as-is'] } });
      expect(params['use']).toEqual(['pretrained, applied as-is']);
      expect(paramsToQuery({ use: 'pretrained, applied as-is' }).filters.modelUse).toEqual(['pretrained, applied as-is']);
    });

    it('serialises page and sort only when non-default', () => {
      expect(queryToParams({ ...base, page: 3 })['page']).toBe('3');
      expect(queryToParams({ ...base, sort: 'year_desc' })['sort']).toBe('year_desc');
    });
  });

  describe('round trip', () => {
    it('survives a full-fat query unchanged', () => {
      const original: SearchQuery = {
        q: 'random forest',
        filters: {
          classification: ['negative'],
          openAccess: true,
          fulltextAvailable: false,
          yearMin: 2015,
          yearMax: 2026,
          license: ['cc by', 'cc by-nc'],
          journal: ['Scientific reports'],
          meshHeadings: ['Humans'],
          keywordsAuthor: ['Machine Learning'],
          pubTypes: ['Journal Article'],
          domainTier1: ['Computer science'],
          domainTier2: ['Machine learning'],
          domainTier3: ['Tomography'],
          learningParadigm: ['supervised'],
          modelFamily: ['deep learning'],
          modelUse: ['trained in this study', 'prompted (zero/few-shot)'],
          modelType: ['random forest'],
          enrichedOnly: true,
        },
        sort: 'year_desc',
        page: 4,
        pageSize: DEFAULT_PAGE_SIZE,
      };

      const params = queryToParams(original);
      const nonNull: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(params)) if (v !== null) nonNull[k] = v;

      expect(paramsToQuery(nonNull)).toEqual(original);
    });

    it('round-trips a default (untouched) query back to the same defaults', () => {
      const original = paramsToQuery({});
      const params = queryToParams(original);
      const nonNull: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(params)) if (v !== null) nonNull[k] = v;
      expect(paramsToQuery(nonNull).filters.classification).toEqual(['positive']);
    });

    it('round-trips a cleared classification as still cleared', () => {
      const cleared = paramsToQuery({ class: '' });
      const params = queryToParams(cleared);
      expect(paramsToQuery({ class: params['class'] ?? undefined }).filters.classification).toEqual([]);
    });

    it('round-trips comma-bearing values in every list facet, untouched', () => {
      const original: SearchQuery = {
        filters: {
          classification: ['positive'],
          journal: ['Bioinformatics Advances (Oxford, England)', 'Nature Methods'],
          meshHeadings: ['Neoplasms, Second Primary'],
          domainTier1: ['Allergy, clinical immunology and immunotherapeutics'],
        },
        sort: 'relevance',
        page: 1,
        pageSize: DEFAULT_PAGE_SIZE,
      };
      const params = queryToParams(original);
      const nonNull: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(params)) if (v !== null) nonNull[k] = v;
      expect(paramsToQuery(nonNull).filters).toMatchObject({
        journal: ['Bioinformatics Advances (Oxford, England)', 'Nature Methods'],
        meshHeadings: ['Neoplasms, Second Primary'],
        domainTier1: ['Allergy, clinical immunology and immunotherapeutics'],
      });
    });
  });

  describe('activeFilterCount', () => {
    it('does not count the positive default as a user-applied filter', () => {
      expect(activeFilterCount({ classification: ['positive'] })).toBe(0);
    });

    it('counts a changed classification', () => {
      expect(activeFilterCount({ classification: ['negative'] })).toBe(1);
    });

    it('counts a cleared classification: it widens the search and nothing else showed it', () => {
      expect(activeFilterCount(paramsToQuery({ class: '' }).filters)).toBe(1);
      expect(activeFilterCount({})).toBe(0);
    });

    it('counts each applied filter group once', () => {
      expect(
        activeFilterCount({
          classification: ['positive'],
          openAccess: true,
          yearMin: 2020,
          modelFamily: ['deep learning'],
          meshHeadings: ['Humans', 'Algorithms'],
        }),
      ).toBe(4);
    });

    it('counts openAccess=false as an applied filter, not as unset', () => {
      expect(activeFilterCount({ openAccess: false })).toBe(1);
    });

  });

  describe('isDefaultClassification', () => {
    it('is true only for exactly the positive default', () => {
      expect(isDefaultClassification(['positive'])).toBe(true);
      expect(isDefaultClassification(['positive', 'negative'])).toBe(false);
      expect(isDefaultClassification([])).toBe(false);
      expect(isDefaultClassification(undefined)).toBe(false);
    });
  });

  describe('queryToHttpParams', () => {
    const base: SearchQuery = { filters: {}, sort: 'relevance', page: 1, pageSize: 25 };

    it('drops every param queryToParams reports as null (at-default)', () => {
      const params = queryToHttpParams(base);
      const dropped = ['q', 'oa', 'ft', 'year', 'lic', 'jrnl', 'mesh', 'kw', 'ptype', 'd1', 'd2', 'd3', 'para', 'fam', 'use', 'mt', 'enriched', 'sort', 'page', 'class'];
      expect(dropped.filter((key) => params.has(key))).toEqual([]);
    });

    it('always sends pageSize, which is never part of the URL itself', () => {
      expect(queryToHttpParams(base).get('pageSize')).toBe('25');
      expect(queryToHttpParams({ ...base, pageSize: 100 }).get('pageSize')).toBe('100');
    });

    it('keeps an explicitly-cleared classification as the literal empty string, not dropped', () => {
      const params = queryToHttpParams({ ...base, filters: { classification: [] } });
      expect(params.has('class')).toBe(true);
      expect(params.get('class')).toBe('');
      // The wire form must be exactly "class=" -- confirms toString() doesn't silently drop it.
      expect(params.toString().split('&')).toContain('class=');
    });

    it('carries every other non-default filter through as its queryToParams string', () => {
      const params = queryToHttpParams({
        ...base,
        q: 'transformer',
        filters: { classification: ['positive', 'negative'], yearMin: 2020, journal: ['Nature'] },
      });
      expect(params.get('q')).toBe('transformer');
      expect(params.get('class')).toBe('positive,negative');
      expect(params.get('year')).toBe('2020-');
      expect(params.get('jrnl')).toBe('Nature');
    });

    it('appends one wire param per value, so a repeated key survives instead of only the last', () => {
      const params = queryToHttpParams({
        ...base,
        filters: { journal: ['Bioinformatics Advances (Oxford, England)', 'Nature Methods'] },
      });
      expect(params.getAll('jrnl')).toEqual([
        'Bioinformatics Advances (Oxford, England)',
        'Nature Methods',
      ]);
    });
  });
});
