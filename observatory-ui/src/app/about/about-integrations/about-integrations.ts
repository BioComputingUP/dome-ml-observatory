import { Component, computed } from '@angular/core';

type Status = 'live' | 'planned';

interface Integration {
  name: string;
  status: Status;
  protocol: string;
  what: string;
  how: string;
  benefit: string;
  /** Path under assets/img/, when a logo asset exists. Omitted entries fall back to a lettermark
   *  tile (about-integrations.html) so the grid never has a broken image -- sourced opportunistically
   *  from each service's own brand assets, not every integration has one available yet. */
  logo?: string;
  /** The Observatory's own entry in that service, when it has one (e.g. its FAIRsharing record).
   *  Shown at the foot of the card. */
  link?: { href: string; label: string };
}

const INTEGRATIONS: Integration[] = [
  // ---- Live today ----
  {
    name: 'Europe PMC',
    status: 'live',
    protocol: 'Web link',
    what: 'The life-sciences literature database run by EMBL-EBI, with abstracts, citations and open-access full text.',
    how: 'Every record with a PMID links directly to its Europe PMC article page.',
    benefit: 'The article, its citations and related papers in one place.',
    // The horizontal "Extended" lockup from europepmc.org/Outreach, not the stacked "Basic" one:
    // Basic is a ~1:1 composition with the wordmark set inside a circle, which is illegible at the
    // 40px row height these cards use. CC BY-SA, used unmodified as their terms require.
    logo: 'assets/img/europe-pmc-logo.png',
  },
  {
    name: 'PMC',
    status: 'live',
    protocol: 'Web link',
    what: 'The full-text archive of biomedical and life-sciences articles.',
    how: 'Records with a PMCID link to the complete open-access article and figures.',
    benefit: 'The whole article with its figures.',
    logo: 'assets/img/pmc-logo.svg',
  },
  {
    name: 'Publisher (DOI)',
    status: 'live',
    protocol: 'Web link',
    what: 'The version of record at the original publisher.',
    how: "Every record with a DOI resolves via doi.org to the publisher's page.",
    benefit: 'The citable version of the article.',
    logo: 'assets/img/doi-logo.svg',
  },
  {
    name: 'Europe PMC data links',
    status: 'live',
    protocol: 'REST API',
    what: 'The datasets, accession numbers and supplementary files Europe PMC links to each paper, from PDB, UniProt, ENA, GEO, BioStudies, Zenodo, Dryad and others.',
    how: 'Fetched for every record and shown on the record page, one card per resource. Search has a Linked data filter.',
    benefit: 'Go from a methods paper to the data it was built and tested on.',
    logo: 'assets/img/europe-pmc-logo.png',
  },
  {
    name: 'DOME Registry',
    status: 'live',
    protocol: 'Cross-reference',
    what: 'The DOME registry of structured, community-reviewed descriptions of ML methods.',
    how: 'Registry entries are matched to papers by PMID or PMCID through EBI Search. The record page links to the entry.',
    benefit: 'Go from a paper to a full, structured description of its method.',
    // The -cropped variant, not the full one: DOME_Registry_Rounded.svg is a 375x375 canvas whose
    // wordmark occupies a 349x78 band, so ~80% of it is empty and object-fit shrank the mark to an
    // illegible sliver. Same asset the record page's Registry card uses, for the same reason.
    logo: 'assets/img/DOME_Registry_Rounded-cropped.svg',
  },
  {
    name: 'EBI Search',
    status: 'live',
    protocol: 'REST API',
    what: "EMBL-EBI's search engine across its data resources, which records the literature that each archive, registry and database entry names.",
    how: 'For every AI/ML methods paper, EBI Search is asked which deposits, bio.tools entries and DOME Registry entries name it. Each one is added to the record’s data links. Databases that only cite the paper as evidence are left out.',
    benefit: 'Finds data and software from a paper even when the paper does not mention them.',
    logo: 'assets/img/embl-ebi-logo.svg',
  },
  {
    name: 'bio.tools',
    status: 'live',
    protocol: 'Cross-reference (EBI Search)',
    what: 'The ELIXIR registry of bioinformatics software and services, each described with EDAM terms.',
    how: 'bio.tools entries that name a paper are found through EBI Search. The record page links to them, and the Linked data filter on Search includes bio.tools.',
    benefit: 'Go from a methods paper to the tool that implements it, with its documentation and downloads.',
    logo: 'assets/img/biotools-logo.svg',
  },
  {
    name: 'OAI-PMH',
    status: 'live',
    protocol: 'OAI-PMH 2.0',
    what: 'The Open Archives Initiative Protocol for Metadata Harvesting, which aggregators use to collect records from repositories.',
    how: 'The AI/ML methods papers can be harvested at /api/oai in Dublin Core, including only records changed since a given date.',
    benefit: 'Any OAI-PMH harvester can add the records to its own catalogue.',
    logo: 'assets/img/oai-pmh-logo.svg',
  },
  {
    name: 'Dublin Core',
    status: 'live',
    protocol: 'DCMI Metadata Terms',
    what: 'The metadata vocabulary that library and repository systems share, with fields such as title, creator, date and rights.',
    how: 'Each AI/ML methods paper is available as a Dublin Core record over OAI-PMH. The catalogue at /api/catalog uses DCMI Terms too.',
    benefit: 'Library catalogues and discovery services can read the records directly.',
    logo: 'assets/img/dublin-core-logo.svg',
  },
  {
    name: 'schema.org',
    status: 'live',
    protocol: 'JSON-LD',
    what: 'The structured-data vocabulary that search engines read.',
    how: 'Each record page includes its record as schema.org JSON-LD, with the classification, provenance and linked data. It is also at /api/records/{id}/jsonld.',
    benefit: 'Search engines can tell what each record is about.',
    logo: 'assets/img/schemaorg-logo.png',
  },
  {
    name: 'Bioschemas',
    status: 'live',
    protocol: 'JSON-LD',
    what: 'The ELIXIR community’s life-science extensions to schema.org.',
    how: 'Record pages describe their EDAM and MeSH terms as ontology identifiers, following the Bioschemas profiles.',
    benefit: 'Life-science registries and FAIR tools can read the records’ subject terms.',
    logo: 'assets/img/bioschemas-logo.svg',
  },
  {
    name: 'W3C DCAT',
    status: 'live',
    protocol: 'DCAT 3',
    what: 'The W3C Data Catalog Vocabulary, which research and public-sector data catalogues use to describe datasets.',
    how: 'The corpus, each release and the API are described in a DCAT catalogue at /api/catalog, which is also included in the home and bulk download pages.',
    benefit: 'Data catalogues and dataset search engines can list the corpus with its size, licence and provenance.',
    logo: 'assets/img/w3c-logo.svg',
  },
  {
    name: 'FAIR Signposting',
    status: 'live',
    protocol: 'HTTP Link headers',
    what: 'Typed HTTP links that lead software from a landing page to its identifier, metadata and licence.',
    how: 'Record pages send cite-as, describedby, license and collection links, and serve JSON-LD to clients that ask for it.',
    benefit: 'FAIR assessment tools and harvesters can find a record’s metadata without reading the page.',
    logo: 'assets/img/signposting-logo.png',
  },
  {
    name: 'Zenodo',
    status: 'live',
    protocol: 'Web link and deposit',
    what: 'The research data archive run by CERN. It holds deposits from individual papers and the Observatory’s corpus releases.',
    how: 'Each corpus release is a new version of one Zenodo record, with the records, the journal totals, a checksum file, the schema and the vocabularies. One DOI always points to the latest version. A paper’s own Zenodo deposits appear in its data links.',
    benefit: 'Permanent, citable copies of the data.',
    logo: 'assets/img/zenodo-logo.svg',
  },
  {
    name: 'FAIRsharing',
    status: 'live',
    protocol: 'Registry record',
    what: 'A registry of data standards, databases and data policies.',
    how: 'Observatory is registered in FAIRsharing as a database record.',
    benefit: 'Researchers, journals and funders can find the Observatory where they look for databases.',
    logo: 'assets/img/fairsharing-logo.svg',
    link: { href: 'https://fairsharing.org/9290', label: 'View the FAIRsharing record' },
  },
  {
    name: 'MCP',
    status: 'live',
    protocol: 'MCP (Streamable HTTP)',
    what: 'The Model Context Protocol, which lets AI assistants call outside tools.',
    how: 'An MCP endpoint at /api/mcp offers read-only tools to search papers, read a record, and look up journals, data resources and corpus figures.',
    benefit: 'An AI assistant can answer questions from the corpus directly.',
    logo: 'assets/img/mcp-logo.svg',
  },
  // ---- Planned ----
  {
    name: 'Hugging Face',
    status: 'planned',
    protocol: 'Web link',
    what: 'The platform where most open machine learning models and datasets are shared.',
    how: 'The schema has a field for links to a paper’s Hugging Face models and datasets. It is not filled yet.',
    benefit: 'Go from a paper to its trained model.',
    logo: 'assets/img/hf-logo.svg',
  },
  {
    name: 'Kaggle',
    status: 'planned',
    protocol: 'Web link',
    what: 'A platform for datasets, notebooks and machine learning competitions.',
    how: 'The schema has a field for links to a paper’s Kaggle datasets and notebooks. It is not filled yet.',
    benefit: 'Go from a paper to the data and code others can run.',
    logo: 'assets/img/Kaggle_logo.png',
  },
  {
    name: 'OpenML',
    status: 'planned',
    protocol: 'REST API',
    what: 'An open platform for sharing machine learning datasets, tasks, runs and benchmarks.',
    how: 'Link papers to the OpenML datasets and runs that use them.',
    benefit: 'Go from a paper to benchmark results you can compare and reproduce.',
    logo: 'assets/img/openml-logo.png',
  },
];

@Component({
  selector: 'app-about-integrations',
  imports: [],
  templateUrl: './about-integrations.html',
  styleUrl: './about-integrations.scss',
})
export class AboutIntegrations {
  // Sorted at read time rather than reordering the literal array above, so the source data can
  // stay grouped by status (matching how new entries actually get added) while the two rendered
  // groups stay alphabetical regardless of insertion order.
  readonly live = computed(() =>
    INTEGRATIONS.filter((i) => i.status === 'live').sort((a, b) => a.name.localeCompare(b.name)),
  );
  readonly planned = computed(() =>
    INTEGRATIONS.filter((i) => i.status === 'planned').sort((a, b) => a.name.localeCompare(b.name)),
  );

  /** First letter(s) for the lettermark fallback tile, shown when an integration has no logo
   *  asset yet. "DOME Registry" -> "DR" (first letter of each word, capped at 2) so multi-word
   *  names stay legible rather than colliding on one letter. */
  initials(name: string): string {
    return name
      .replace(/\(.*?\)/g, '')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((word) => word.charAt(0).toUpperCase())
      .join('');
  }
}
