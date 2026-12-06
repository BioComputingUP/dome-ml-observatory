/**
 * Whether a paper can be read, for the open-access and full-text filters, counts and metadata.
 *
 * Europe PMC's `open_access` and `fulltext_available` say whether Europe PMC holds an open copy.
 * A preprint is free to read on its own server (bioRxiv, medRxiv, Research Square and the rest)
 * whatever Europe PMC holds, yet on 2026-12-06 the two flags read false for 35,470 of the 38,880
 * AI/ML preprints, and the site called them closed and without full text. Every place that answers
 * "can this be read" counts a preprint as yes. The stored flags are left as Europe PMC gave them.
 *
 * A preprint is Europe PMC source `PPR`, or carries the `Preprint` publication type for a record
 * the capture pass has not reached.
 */
export type AccessField = 'source.access.open_access' | 'source.access.fulltext_available';

const PREPRINT_MATCHES = [
  { 'source.epmc_source': 'PPR' },
  { 'content_filters.pub_types': 'Preprint' },
];

/** Query clause: records that can (`want` true) or cannot be read by this measure. */
export function freeToReadMatch(field: AccessField, want: boolean): Record<string, unknown> {
  if (want) return { $or: [{ [field]: true }, ...PREPRINT_MATCHES] };
  return {
    [field]: false,
    'source.epmc_source': { $ne: 'PPR' },
    'content_filters.pub_types': { $ne: 'Preprint' },
  };
}

/** Aggregation expression, true when the record can be read by this measure. */
export function freeToReadExpr(field: AccessField): Record<string, unknown> {
  return {
    $or: [
      { $eq: [`$${field}`, true] },
      { $eq: ['$source.epmc_source', 'PPR'] },
      {
        $in: [
          'Preprint',
          {
            $cond: [{ $isArray: '$content_filters.pub_types' }, '$content_filters.pub_types', []],
          },
        ],
      },
    ],
  };
}
