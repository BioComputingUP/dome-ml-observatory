# Changelog

All notable changes to the DOME Observatory record schema and its controlled vocabularies.
Format loosely follows [Keep a Changelog](https://keepachangelog.com/); versioning is semver —
see `README.md` for what counts as major/minor/patch here.

## Unreleased

**Enrichment load and ingestion cleaning c2, 2026-12-06 (no schema change).** The e3 cohort
`batch3_all_remaining` was merged into moros: 263,873 documents, so all 363,946 enriched documents are
now e3. The 3,532 earlier e1 enrichments are kept in `enrichment_history`. The loader in
dome-ml-observatory-triage now cleans closed-vocabulary values with rule set **c2**: c1 plus a reviewed
alias map (`curation_criteria/cleaning/c2_aliases.json`) of EDAM exact synonyms and spelling variants
for existing labels, e.g. `Endocrinology` -> `Endocrinology and metabolism`, `Ophthalmology` ->
`Opthalmology`. `llm_enrichment.vocab_violations` may therefore carry `cleaned:c2:<field>:alias:<raw>-><label>`
alongside the c1 forms. No published vocabulary, shape or `schema_version` changed: moros stays at 1.9.2.
(True when written; v1.10.0, below, followed later the same day.)

**Repository rename, 2026-09-07.** The upstream write-side repository was renamed
`dome-observatory-triage` → `dome-ml-observatory-triage`, so its name matches this one and the pair
reads as one system. Nothing about the schema changed. Every reference in this repository was
updated except the two published releases below: `v1.2.0/` and `v1.3.0/` still name
`dome-observatory-triage` in their `description`, because a release folder is immutable once
published (see `README.md`) and is never edited in place. GitHub redirects the old name, so those
strings still resolve. The next release will carry the new name.

## v1.10.0 — 2026-12-06

**Added (record schema):** `publication_metadata.journal_ids` {`key`, `nlmid`, `issn`, `essn`,
`iso_abbreviation`}: the journal's identifiers as Europe PMC gives them on the record, and `key`, the
stable journal identity (`nlm:<NLM id>`, else `issn:<ISSN>`, else `essn:<eISSN>`). The Journals page
groups on `key`, so title variants of one journal ("PloS one" / "PLoS One") count as one journal. Null
throughout means never looked up; `key: ""` means looked up, with no journal identifier (preprints).

**Added (second collection):** `journal-totals.schema.json` describes `JournalTotals`, one document
per journal key in the same database. Each holds the journal's whole Europe PMC output (every record,
AI/ML or not), overall and per publication year, counted to the same cutoff the corpus was fetched
to (`as_of`, read off dome-ml-observatory-triage's coverage ledger). The Journals page divides a
journal's AI/ML papers by it, which separates journals that publish mostly AI/ML from large journals
that publish many AI/ML papers among many more. The totals are recounted after every batch load
(that repository's `journal-totals` skill), so a cutoff change is not a schema change.

**Migration note:** additive. `migrate_v1_10_0.py` stamps 1.10.0 and sets every `journal_ids` leaf to
null on existing records, then `load_fields.py --mode journal_ids` fills them from a Europe PMC
metadata pass. New batches carry them from ingestion. Consumers that ignore unknown fields need
nothing. The example record shows the group null: it was published before the backfill.

**Correction (2026-12-06, after the first count):** a JournalTotals document's `by_year` values sum to
*at most* `total`, not exactly to it, as `journal-totals.schema.json` says. Europe PMC holds records
with no publication year: one journal has 364 of its 542, new PMC deposits. They count in `total` and
in no year, just as the corpus leaves a record with no `pubYear` out of every year. The checks before
loading are about completeness instead: every record of Europe PMC's count is accounted for. The
release's description text will say so from the next release; the shape is unchanged.
First count: 8,136 journals at FIRST_PDATE ≤ 2026-09-10, FIRST_IDATE ≤ 2026-09-15, 7,896 with an ISSN
to count by.

**Ran on 2026-12-06:** all 876,324 documents are at 1.10.0. `journal_ids` was looked up on 876,286
of them and 817,898 carry a `key`; `JournalTotals` holds 8,136 journals, 7,896 of them counted
(`verify_corpus.py`, no failed invariant).

## v1.9.2 — 2026-11-25

**Changed (vocabulary, `vocab/data-resources.json` only):** adds `modelarchive` (ModelArchive,
run by SIB Swiss Institute of Bioinformatics and the Biozentrum, University of Basel; an ELIXIR
Deposition Database; Node CH). It is one of three depositors whose links Europe PMC's `/datalinks`
route lists as external links; the data-links merge now keeps those three (Dryad, EMDB,
ModelArchive) and refuses the rest of that route's external links, mostly curated databases'
reference pages for the paper, metrics and reviews. See dome-ml-observatory-triage
`docs/data_links_sources.md` §3. 91 resources. The schema differs from v1.9.1 only in `$id`.

**Migration note:** nothing for consumers. `migrate_v1_9_2.py` moves the stamp from 1.9.1.

**Ran on 2026-11-25:** `migrate_v1_9_2.py --confirm` stamped all 876,324 documents. The data-links
refresh then loaded (`load_fields.py --mode data_links`): 367,938 documents changed, 0 errors. It
added Europe PMC's `/datalinks` route (curated submissions on 6,724 records, kept external-link
deposits on 1,286), refreshed EBI Search for every positive (13,197 positives gain a link no Europe
PMC route had), and covered the 40,176 records added since September. 41,508 AI/ML methods papers
now link a data resource (40,730 before). The `preprints` and `identifiers` loads changed nothing.
`verify_corpus.py` passes and `check_alignment.py --live` reports `aligned`.

## v1.9.1 — 2026-11-25

The data-resources vocabulary is complete: every designation list is sourced, and every resource
names its host and ELIXIR Nodes with the page they were read from.

**Changed (vocabulary, `vocab/data-resources.json` only):**
- `elixir_cdr`: the 41-entry ELIXIR Core Data Resource list, from a copy of the ELIXIR page supplied
  by the project owner (the site refuses automated requests). 28 catalogue resources carry it;
  member databases of an umbrella entry carry the umbrella (IntAct and MINT: IMEx; Pfam: InterPro;
  UniParc: UniProt; ENA assemblies: ENA).
- `elixir_edd`: the 18-entry ELIXIR Deposition Database list, read from the Internet Archive's copy
  of the ELIXIR page dated 2026-08-31, which includes the January 2026 additions. ELIXIR's own
  announcement of that round says 17; the page lists 18 and is followed. 16 catalogue resources
  carry it; DisProt, LIPID MAPS and ModelArchive have no slug yet.
- `elixir_nodes` (top level): all 25 ELIXIR Nodes, EMBL-EBI included.
- Per resource: `host`, the new `host_source` (the page the host was read from), and
  `elixir_nodes`, one per institution that runs the resource in an ELIXIR member country. Joint
  resources keep every partner: EGA is EMBL-EBI and Spain (CRG), UniProt EMBL-EBI and Switzerland
  (SIB), MINT EMBL-EBI and Italy. Resources run by intergovernmental bodies (CERN's Zenodo, the
  EMA's register, GBIF) or by commercial platforms carry no Node.
- `embl_ebi` now follows the Node list: MINT and ProteomeXchange gain it (their data are released
  through IntAct and PRIDE at EMBL-EBI). 38 resources.

The schema differs from v1.9.0 only in `$id`; the other three vocabularies are byte-identical.

**Migration note:** nothing for consumers. In dome-ml-observatory-triage, `migrate_v1_9_1.py`
stamps 1.9.1 on every document, from 1.8.0 (v1.9.0 was never stamped on moros) or 1.9.0.

**Ran on 2026-11-25:** `migrate_v1_9_1.py --confirm` stamped all 876,324 documents 1.8.0 -> 1.9.1;
`check_alignment.py --live` reports `aligned` and `verify_corpus.py` passes.

## v1.9.0 — 2026-11-25

A vocabulary describing every data-link resource: what kind of resource it is, who runs it, and how
it is designated.

**Added (vocabulary):** `vocab/data-resources.json`, copied verbatim from dome-ml-observatory-triage
`curation_criteria/data_resources_vocab.json`. One entry per resource slug the data-links merge can
emit (90, the whole of `datalinks_resources.RESOURCES`), each with the slug's `label` and `category`
as stored in documents, plus:
- `kind`: `data`, `ontology`, `identifier`, `code`, `model_hub`, `software_registry` or
  `transparency_report`. Only `data` resources are ranked on the Observatory's Data page.
- `host`: who runs the resource, where known.
- `embl_ebi`: hosted at EMBL-EBI, or EMBL-EBI is a named operating partner (36 resources).
- `gcbr`: the Global Core Biodata Resource the resource is, or belongs to, named as the GBC list
  names it (29 resources; PRIDE, for one, carries "ProteomeXchange Consortium").
- `elixir_cdr`, `elixir_edd`, `elixir_nodes`: ELIXIR Core Data Resource, ELIXIR Deposition Database
  and the ELIXIR Nodes that run it. The top-level `elixir_nodes` lists every Node, including Nodes
  with no resource in this table, so a filter can offer all of them.

The top-level `designations` block gives each designation's source URL, retrieval date and `status`.
**The three ELIXIR designations are `pending` in this release**: elixir-europe.org refused automated
requests on 2026-11-25, so their values are null (unknown, not "no") until they are filled from a
copy of the pages in a patch release.

**Changed (descriptions only):** `content_filters.learning_paradigm` now lists all five terms
(self-supervised was added in v1.7.0), and `data_links.resources[].resource` points at the new
vocabulary. No field was added, removed or retyped. The other three vocabularies are byte-identical
to v1.8.0.

**Migration note:** nothing for consumers; documents store only the slug. In
dome-ml-observatory-triage, `migrate_v1_9_0.py` moves `schema_version` from 1.8.0 to 1.9.0 in one
`updateMany`. The example is the v1.8.0 example restamped, as for v1.5.1.

**Superseded the same day by v1.9.1**, which completed the vocabulary; moros went from 1.8.0
straight to 1.9.1 and was never stamped 1.9.0.

## v1.8.0 — 2026-11-20

Re-enriching a record no longer loses its earlier enrichment.

**Added:** `enrichment_history` (top-level array, oldest first). When dome-ml-observatory-triage's
`load_enrichment.py` sets an enrichment from a different prompt or batch over an existing one, it first
appends the existing `llm_enrichment` group and its `content_filters` enrichment values
(`domain_tier1`-`3`, `learning_paradigm`, `model_family`, `model_type`, `model_use`), with
`superseded_at` and `superseded_by` {`prompt_version`, `batch_id`}. Re-loading the batch a record already
holds adds nothing. The current enrichment stays where it was, in `llm_enrichment` and `content_filters`,
and is the only one the Observatory shows: the API, record pages, JSON-LD and OAI-PMH withhold
`enrichment_history` (`PUBLIC_RECORD_PROJECTION` in `observatory-ws/src/records/schemas/record.schema.ts`).

**Vocabularies:** unchanged from v1.7.0 (byte-identical).

**Ingestion cleaning (no schema change, recorded here because it changes stored values).** From this
release every enrichment load runs dome-ml-observatory-triage `moros_pipeline/scripts/enrichment_clean.py`
(rule set `c1`). A closed-vocabulary value the parser flagged but kept is moved to the field it belongs to,
trimmed to the field's cap or dropped, so no record holds a value these vocabularies do not define. Each
change is appended to `llm_enrichment.vocab_violations` as `cleaned:c1:<field>:<action>:<value>`.

**Migration:** additive. `migrate_v1_8_0.py` sets `enrichment_history: []` and the version on every
record (after `migrate_v1_7_0.py`). Consumers that ignore unknown fields need no change.

**Ran on 2026-11-20:**
- moros migrated 1.6.0 -> 1.7.0 -> 1.8.0 (876,324 records; `migrate_v1_7_0.py`, `migrate_v1_8_0.py`).
- The first e3 load: 100,073 records (cohorts `core_bioinformatics` and `batch2_high_impact`, GLM-5.3-Flash on
  the EMBL-EBI gateway); ingestion cleaning changed 277 of them. No record was superseded, so every
  `enrichment_history` is still empty. 151 records truncated at the length limit were not loaded.
- The same cleaning applied to the 140 records already enriched with e1, which keep their e1 tags.
- Enriched records: 3,532 -> 103,605. `verify_corpus.py` and `check_alignment.py --live` pass.

**Still pending:** the human-rater half of e3's pre-registered validation.

## v1.7.0 — 2026-11-17

How a paper obtains its models, and the life-science model types the seed vocabulary lacked: the
vocabularies of enrichment prompt e3, the production enrichment prompt from this release.

**Added:** `content_filters.model_use` (array of strings, at most 2, a closed vocabulary). It records
how the paper obtains the model(s) it uses: `trained in this study`, `fine-tuned or adapted`,
`pretrained, applied as-is` or `prompted (zero/few-shot)`. It is defined in `vocab/modelling-branch.json`,
and enrichment prompts e2 and e3 fill it. With it, `learning_paradigm` describes only learning done in the
paper itself. It is empty until such an enrichment runs, and it stays empty on records enriched with
prompt e1, which never asked; `llm_enrichment.prompt_version` tells the two apart.

**Changed (vocabularies, additive):** `vocab/modelling-branch.json` and `vocab/model-type-seed.json` are
now prompt e3's, copied verbatim from dome-ml-observatory-triage `curation_criteria/e3/`. They are a strict
superset of v1.6.0's, so every value stored under an earlier release stays valid.
- **learning_paradigm** gains `self-supervised`.
- **model_family** gains `active learning`, `multimodal learning` and `physics-informed machine learning`.
- **The new `model_use` field** is added to this file (see Added).
- **The model-type seed** goes from 76 to 99 canonical terms:
  - three terms added by prompt e2;
  - 20 life-science types added by e3: protein, genomic and chemical language models, pathology foundation
    model, graph embedding, AlphaFold, Segment Anything Model, DenseNet, VGG, EfficientNet, MobileNet,
    Inception, Faster and Mask R-CNN, Cox proportional hazards model, random survival forest, multiple
    instance learning, physics-informed neural network, Kolmogorov-Arnold network and ARIMA;
  - aliases on six existing terms (ResNet, U-Net, graph neural network, vision transformer, LSTM, linear regression).

  Each new e3 term was mentioned by at least 100 positives in the corpus. The evidence and every change
  are in dome-ml-observatory-triage `curation_criteria/e2/PROVENANCE.md` and `curation_criteria/e3/PROVENANCE.md`.

**Changed (descriptions):**
- `llm_enrichment.provider` names its values: `deepseek` (prompt e1), `zai` (e2) and `embl-ebi` (e3, GLM-5.3-Flash
  on the EMBL-EBI LLM gateway).
- `llm_enrichment.model_id` is the id the provider reports, e.g. `zai-org/GLM-5.3-Flash`.
- `llm_enrichment.prompt_version` is `e1`, `e2` or `e3`.

**The corpus becomes mixed.** Records enriched before this release keep their e1 tags and an empty
`model_use`. New enrichments use e3.

**Validation status of e3.** e3 differs from e2 by added seed lines only, so it carries e2's validation.
- On heldout250, all three modelling fields are correct in 87% of papers, against 48% for e1.
- An Opus 5.5 judge passes every pre-registered primary unit on 250 untouched papers.
- On EMBL-EBI's gateway, e3 reproduces the Z.ai e2 run on those 250 papers about as closely as Z.ai
  reproduces itself.
- The human-rater half of the pre-registered validation is pending.

**Migration note:** additive for consumers; a reader that ignores unknown fields needs nothing. In
dome-ml-observatory-triage, `migrate_v1_7_0.py` moves `schema_version` from 1.6.0 to 1.7.0 and sets
`content_filters.model_use` to `[]` on every document, in one `updateMany`. It does not move
`record_modified`. `load_enrichment.py` refuses e2 and e3 events until that has run. The example is
v1.6.0's record as the migration leaves it: no record carries e3 tags yet.

**Pending at release:**
- the migration on moros;
- the first e3 load: 13,042 papers in 27 core bioinformatics journals, enriched 2026-11-16/17;
- this repository's apps showing `model_use` (`record.model.ts`, `vocab.model.ts`, the facet stats).

## v1.6.0 — 2026-09-15

A record-level datestamp, so the corpus can be harvested incrementally.

**Added:** top-level `record_modified` (`string | null`, date-time): when the record last changed in
a field the Observatory's metadata exposes -- the Dublin Core served over OAI-PMH and the schema.org
JSON-LD on record pages. UTC to the second, `YYYY-MM-DDThh:mm:ssZ`, which is OAI-PMH's granularity
and one fixed width, so values compare correctly as strings. It moves when a load writes the
document, or when an enrichment, licence, preprint, data-links or identifiers write changes one of
its values; never for a citation-count refresh or a version-stamp migration, so neither forces a
full re-harvest. OAI-PMH `from`/`until` and the sitemap's `lastmod` read it.

**Changed (description):** `schema_version` is bumped on every release, a vocabulary-only release
included (the v1.5.1 precedent), not only when the document shape changes.

**Migration note:** additive for consumers; a reader that ignores unknown fields needs nothing. In
dome-ml-observatory-triage, `migrate_v1_6_0.py` moves `schema_version` from 1.5.1 to 1.6.0 and sets
`record_modified` to the migration's run time on every document, in one `updateMany` (a harvester's
first harvest is a full one whatever the date says; the group timestamps stay as provenance). Its
`ensure_indexes.py` then builds `record_modified_positive` (`{record_modified: 1, _id: 1}`, partial
on positives), the keyset the OAI-PMH and sitemap walks page by. The example predates the migration,
so its `record_modified` is null.

**Migrated 2026-09-15:** `migrate_v1_6_0.py` stamped all 846,716 documents (`record_modified` = 2026-09-15T20:09:03Z)
and `ensure_indexes.py` built `record_modified_positive` in 2.8 s. `verify_corpus.py` passed and
`check_alignment.py --live` reported `aligned`.

## v1.5.1 — 2026-09-15

The two modelling vocabularies carry ontology ids for their terms.

**Changed (vocabulary metadata, additive):** every term in `vocab/modelling-branch.json` and
`vocab/model-type-seed.json` gains `ontology_mappings`, plus an `ontology_mappings_added` note,
copied verbatim from upstream. Each entry is an accepted match to a MeSH, AIO, NCIT, OBI, SWO,
STATO or EDAM term, with its `id`, `iri`, `label`, SKOS `predicate` and provenance. 87 mappings:
13 of the 17 learning-paradigm and model-family terms, and 31 of the 76 model-type seed terms (16
with a MeSH id, up from 2). No term, label, alias, `mesh_id` or `max_tags` changed.
`vocab/domain.json` and the record shape are unchanged; the schema differs from v1.5.0 only in `$id`
and the `content_filters` description. How the ids were sourced:
[`docs/vocabulary_ontology_mappings.md`](https://github.com/BioComputingUP/dome-ml-observatory-triage/blob/main/docs/vocabulary_ontology_mappings.md) in dome-ml-observatory-triage.

**Migration note:** nothing for consumers. Nothing previously valid became invalid, and the
enrichment prompt renders identically. In dome-ml-observatory-triage, `migrate_v1_5_1.py` moves
`schema_version` from 1.5.0 to 1.5.1 in one `updateMany`. Rebuild the apps so `CURRENT` and the UI
vocabulary copy follow.

## v1.5.0 — 2026-09-14

EBI Search's database-side links join Europe PMC's in `data_links`, and the DOME Registry
cross-reference is filled.

**Added (inside the existing arrays; no field path added or removed):**
- `data_links.sources` may carry `"ebisearch"`: the record's links were also looked up in EBI
  Search, where a repository, bio.tools or the DOME Registry names the paper by its PMID, PMCID or
  DOI. Positives only; present even when EBI Search found nothing.
- `data_links.resources[].routes`: every route that found a link to the resource
  (`tm_accession`, `tm_supplementary`, `ext_links`, `derived`, `ebisearch_xref`,
  `ebisearch_domain`), so a card can say when the article and the repository agree.
- `data_links.resources[].browse_url`: one page at the source listing every entry of the resource
  for the paper, where the source has one (NCBI GEO today); null otherwise.
- `data_links.links[].matched_by` (`pmid` | `pmcid` | `doi`) and `.source_domain` (the EBI Search
  domain that asserted the link); null for the Europe PMC routes.
- Documented values: `obtained_by` gains `ebisearch_xref` and `ebisearch_domain`; `relationship`
  gains `IsReviewedBy` (DOME Registry) and `IsDescribedBy` (bio.tools); categories gain
  `Software Registries` and `Transparency Reports`; resources gain bio.tools, DOME Registry, iProX,
  jPOST, Panorama Public, MassIVE, NODE, European Variation Archive, DGVa, Single Cell Expression
  Atlas, FAIRDOMHub, Physiome Model Repository and Cell Collective.

**Changed (value, not shape):** `identifiers.dome_registry` is filled for positives from the DOME
Registry's EBI Search entries: the entry id, `""` when looked up and none names the paper, `null`
when never looked up.

**Changed (what existing records hold):** every link is filed under its home resource before the
dedupe, so an ArrayExpress `E-GEOD-n` mirror is the GEO series `GSEn`, a versioned dbGaP study
(`phs000310.v1.p1`) is the study, and a PXD dataset sits under the ProteomeXchange partner EBI
Search says hosts it.

**Which EBI Search domains count** (decided 2026-09-14; listed with reasons in
dome-ml-observatory-triage's `docs/data_links_sources.md`): assets from the paper -- deposited data
(ENA, GEO, ArrayExpress, PRIDE and the ProteomeXchange partners, MassIVE, PDBe, EMDB, EMPIAR,
BioImage Archive, BioStudies, BioModels, MetaboLights, EGA, dbGaP, EVA, DGVa, NODE, FAIRDOMHub,
Physiome, Cell Collective, Single Cell Expression Atlas), bio.tools, the DOME Registry and
BioStudies' literature entries. Databases that cite a paper as curation evidence (UniProt, PDBe-KB,
InterPro, GO, IntAct, Reactome, ChEMBL, GWAS Catalog, ...), MeSH, Expression Atlas experiments and
GEO DataSets are not data links.

**Migration note:** additive for consumers — every new element key is optional (a record the build
withholds keeps its v1.4.0 elements until a later build completes it) and no existing key changed
meaning. In dome-ml-observatory-triage, `migrate_v1_5_0.py` moves `schema_version` from 1.4.0 to
1.5.0 in one `updateMany`; the rebuilt links and the identifier then arrive through
`load_fields.py --mode data_links` and `--mode identifiers`. Deploy this release's apps before that
load, and restart `observatory-ws` after it: the `data_resource` facet is boot-loaded.

**Pending at release:** the corpus load. Until it runs, live records stay at v1.4.0 and carry none
of the new keys or values; the apps render both shapes.

**Loaded 2026-09-15:** `load_fields.py --mode data_links` and `--mode identifiers` ran against
the whole corpus; every document then moved to v1.5.1.

## v1.4.0 — 2026-09-14

Europe PMC's data links for every paper, and the upstream authoring of v1.3.0.

**Added:**
- `data_links` — a new group holding the datasets, database accessions, data citations and
  supplementary files Europe PMC links to the paper, so a record can hand a reader straight to the
  PDB entries, GEO series, Zenodo deposits or BioStudies files behind a method. Two layers:
  - the summary captured from the Europe PMC search record: `has_data`, `tags`,
    `accession_types`, `db_cross_references`. `has_data: null` means never captured;
  - the links from a separate fetch (the annotations API, the `/datalinks` Scholix endpoint, the
    derived BioStudies entry): `fetched_at`, `sources`, `link_count`, `truncated`, `resources[]`
    (one entry per linked resource, always complete — the unit the record page renders a card
    for) and `links[]` (deduplicated detail, capped at 50 per resource and 300 per record).
    `fetched_at: null` means no fetch yet; a fetch that found nothing sets it with `link_count: 0`.
  `resources` and `links` are the first arrays of objects in the record; `validate.py`'s `items`
  support covers them.

**Changed (descriptions only):** `identifiers.epmc_id`, `source.epmc_source` and
`publication_metadata.preprint_server` now point at `docs/preprint.md` in
`dome-ml-observatory-triage`, where the spec moved; the top-level description names that
repository by its current name (see Unreleased below for why v1.2.0/v1.3.0 cannot).

**Changed (widened, additive):** `source.epmc_source`'s enum now lists every Europe PMC source code
(`MED`, `PPR`, `PMC`, `AGR`, `PAT`, `CBA`, `CTX`, `ETH`, `HIR`, `NBK`). v1.3.0 listed five, but the
first corpus-wide capture (2026-09-14) found `ETH` (93 theses) and `CTX` (21) as well, which v1.3.0
would have rejected. Nothing previously valid becomes invalid.

**Migration note:** additive — no existing field changed, renamed or retyped, and no consumer
breaks. `dome-ml-observatory-triage`'s `migrate_v1_4_0.py` sets every document from 1.2.0 to 1.4.0
in one in-place `updateMany`, writing the three v1.3.0 fields as `null` and the `data_links` group
at its never-looked-up values; the real values then arrive per document through
`load_fields.py --mode preprints` and `--mode data_links`. Until that migration runs, documents
carry no `data_links` key at all, which is why `record.model.ts` types it optional. The example
record shows the group unpopulated: no corpus record carries real link data yet, and this folder
never invents one.

**Resolves v1.3.0's "Still pending":** `SCHEMA_VERSION` in `dome-ml-observatory-triage`'s
`schema.py` is 1.4.0 and it emits all three preprint fields.

## v1.3.0 — 2026-09-07

Three additive fields so a preprint can say where it was posted. 56,863 corpus documents are
preprints and every one has `publication_metadata.journal: null`, because Europe PMC returns no
`journalTitle` for a `SRC:PPR` record — so the Observatory showed them with no venue at all.

**Added:**
- `publication_metadata.preprint_server` — the server's own name, as Europe PMC gives it in
  `bookOrReportDetails.publisher` (`bioRxiv`, `medRxiv`, `Research Square`, `Preprints.org`, …),
  verbatim casing.
- `source.epmc_source` — which Europe PMC index the record came from: `MED`, `PPR`, `PMC`, `AGR`,
  `PAT`. The authoritative "is this a preprint" test. The corpus query applies no `SRC:`
  restriction, so all five occur.
- `identifiers.epmc_id` — Europe PMC's own accession (`PPR18364`). A Europe PMC article URL is
  `/article/{source}/{id}`, so without this a preprint cannot be linked correctly; the pmid-based
  `/article/MED/` form the frontend builds today is wrong for the 3,157 preprints that carry a PMID.

**Migration note:** additive — no existing field changed, renamed or retyped, and no consumer
breaks. All three read `null` on every document in the corpus right now: nothing populates them
yet. `preprint.md` at the repo root is the specification for the Europe PMC capture and the
~56,863-document backfill that will. Until that runs, `observatory-ui` infers the server from the
DOI prefix at display time (`src/app/core/venue.ts`, table verified against Europe PMC 2026-09-07,
100% prefix coverage of current preprints) and prefers the stored field the moment it appears.

**Still pending:** the upstream `SCHEMA_VERSION` in `dome-ml-observatory-triage`'s `schema.py` is
still `1.2.0`. It has to be bumped to `1.3.0` in the same change that starts emitting these three
fields, or newly-loaded documents will claim a version whose fields they lack.

## v1.2.0 — 2026-09-07 (catch-up; shape dated 2026-09-03)

**A catch-up release, not new work.** The corpus has carried `schema_version: "1.2.0"` on every
document since the 2026-09-03 load, and `dome-ml-observatory-triage`'s `schema.py` has been at 1.2.0
since then, but this folder still stopped at v1.1.0. This publishes the shape that is already live
so the changelog has no hole. Cut alongside v1.3.0.

**Added:**
- `source.decision_provenance` — `llm` / `human_curated` / `registry_confirmed`, never null. Says
  WHO decided a record's classification, which a null `provider` only failed to say. Corpus-wide:
  840,537 llm, 5,960 human_curated, 219 registry_confirmed.
- `publication_metadata.citation_count_updated` and `.citation_source` — so a populated count says
  when it was fetched and from where. A count that cannot be dated ages invisibly, and this is what
  lets a refresh re-fetch only stale entries.

**Changed (descriptions only, no shape change):**
- `publication_metadata.citation_count` was documented as a never-populated placeholder. It is real
  as of the 2026-09-03 load: 830,689 of 846,716 documents (98.11%) carry a count. `null` means "not
  available", never zero.
- `llm_classification` no longer implies the LLM decided every record, and its corpus counts are
  refreshed to the post-2026-09-03 figures (366,234 positive / 473,503 negative / 6,979
  undeterminable).
- `vocab/domain.json` gains `parent_ids` on every term plus a `parent_ids_added` provenance note,
  copied verbatim from upstream. Additive: all 259 terms, their labels, their tier assignments and
  every `max_tags` are unchanged, so nothing previously valid became invalid.

**Migration note:** additive — no existing field changed, renamed or retyped. Every document in the
corpus already conforms; this release documents them rather than asking anything to migrate.

## v1.1.0 — 2026-08-31

Initial publication of this `schema/` folder, brought forward because the search UI and record
page needed it then rather than later. Not a schema
change in itself — the shape and version number (`1.1.0`) already existed in
`dome-triage/mongo_landscape_export/scripts/schema.py`; this is that same shape published here as
a versioned, documented artifact for `observatory-ui` (and, from Phase 5, `observatory-ws`) to
depend on.

**Migration note:** none — this is the first release in this folder. Every one of the 827,061
records in the corpus already conforms to this shape.

**Contents:**
- `ai-ml-landscape.schema.json` — all 5 top-level groups (`identifiers`, `publication_metadata`,
  `source`, `content_filters`, `llm_classification`, `llm_enrichment`), documented field-by-field.
- `ai-ml-landscape.example.json` — one real, positive-classified, open-access record with a full
  identifier set (pmid/pmcid/doi). Its `content_filters` enrichment fields and all of
  `llm_enrichment` are null/empty, same as every other record right now — see the next entry.
- `vocab/domain.json`, `vocab/modelling-branch.json`, `vocab/model-type-seed.json` — the
  controlled vocabularies the enrichment pass (not yet run at this version's publish date) will
  populate `content_filters.domain_tier1-3` / `learning_paradigm` / `model_family` / `model_type`
  from.

**Known state at publish time:** the AI/ML enrichment pass (`content_filters.domain_tier1-3`,
`learning_paradigm`, `model_family`, `model_type`, and all of `llm_enrichment`) has not run on any
record yet. The fields exist in every document (per `schema.py`'s deliberate design — see that
file's docstring) but are `null`/`[]` across the whole corpus. Gavin is loading an initial
enriched batch (~10-20k of the 355,569 positive records) into Mongo shortly after this version's
publish date. **This does not require a schema version bump** — the shape doesn't change, only the
data populating it does. Coverage numbers shown in the UI become live once that batch lands.
