import { TestBed } from '@angular/core/testing';
import { StatusBadge } from './status-badge';
import { AiMlRecord } from '../../core/record.model';

function record(access: AiMlRecord['source']['access']): AiMlRecord {
  return {
    _id: 'pid-1',
    schema_version: '1.6.0',
    identifiers: { pmid: '34265844', pmcid: 'PMC8371605', doi: '10.1038/s41586-021-03819-2', epmc_id: '34265844', dome_registry: null, bioai_repo: null, huggingface: null, kaggle: null, zenodo: null },
    publication_metadata: { title: 't', abstract: null, authors: null, year: 2021, journal: 'Nature', citation_count: null },
    source: { abstract_source: null, metadata_repair_sources: null, epmc_source: 'MED', access },
    content_filters: { mesh_headings: [], pub_types: [], keywords_author: [], domain_tier1: null, domain_tier2: [], domain_tier3: [], learning_paradigm: [], model_family: [], model_type: [] },
    llm_classification: { provider: null, model_tier: null, model_id: null, mode: null, classification: 'positive', rationale: null, prompt_version: null, ruleset_sha256: null, batch_id: null, timestamp: null },
    llm_enrichment: { provider: null, model_tier: null, model_id: null, mode: null, rationale: null, prompt_version: null, ruleset_sha256: null, batch_id: null, timestamp: null, vocab_violations: null, parse_status: null, input_tokens: null, output_tokens: null, cache_hit_tokens: null, parse_fallback_used: null },
  };
}

function chips(rec: AiMlRecord): string[] {
  const fixture = TestBed.createComponent(StatusBadge);
  fixture.componentRef.setInput('record', rec);
  fixture.detectChanges();
  const items = (fixture.nativeElement as HTMLElement).querySelectorAll('.badge-chip');
  return Array.from(items, (li) => li.textContent?.trim() ?? '');
}

describe('StatusBadge', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [StatusBadge] }).compileComponents();
  });

  it('shows open access and full text as separate chips', () => {
    const shown = chips(record({ open_access: true, license: 'cc by', fulltext_available: true }));
    expect(shown).toContain('Open access');
    expect(shown).toContain('Full text');
  });

  it('says closed access, and no full text chip, when neither flag is set', () => {
    const shown = chips(record({ open_access: false, license: null, fulltext_available: false }));
    expect(shown).toContain('Closed access');
    expect(shown).not.toContain('Full text');
  });

  it('counts a preprint as open access with full text, whatever Europe PMC holds', () => {
    // A bioRxiv preprint's shape on 2026-12-06: both Europe PMC flags false.
    const rec = record({ open_access: false, license: '', fulltext_available: false });
    rec.source.epmc_source = 'PPR';
    const shown = chips(rec);
    expect(shown).toContain('Open access');
    expect(shown).toContain('Full text');
    expect(shown).not.toContain('Closed access');
  });

  it('says "No model details" only on a positive record: the others are never enriched', () => {
    const access = { open_access: false, license: null, fulltext_available: false };
    expect(chips(record(access))).toContain('No model details');
    const negative = record(access);
    negative.llm_classification.classification = 'negative';
    expect(chips(negative)).not.toContain('No model details');
  });
});
