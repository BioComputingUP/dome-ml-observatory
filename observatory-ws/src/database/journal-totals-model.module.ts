import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Schema } from 'mongoose';

/**
 * The JournalTotals collection (schema v1.10.0, schema/releases/<CURRENT>/journal-totals.schema.json):
 * one document per journal key holding the journal's whole Europe PMC output at the corpus cutoff,
 * written by dome-ml-observatory-triage's load_journal_totals.py. Same database and connection as
 * Content -- not a second database. Read-only here, like everything else in this service.
 *
 * The collection name is fixed by the schema release rather than configured: unlike Content's, it has
 * never differed between environments, and a second collection setting would be one more thing for a
 * deploy to get wrong.
 */
export const JOURNAL_TOTALS_COLLECTION = 'JournalTotals';
export const JOURNAL_TOTALS_MODEL = 'JournalTotals';

export interface JournalTotalsDocument {
  _id: string;
  key: string;
  status: 'ok' | 'no_issn' | 'not_counted';
  total: number | null;
  by_year: Record<string, number> | null;
  as_of: { ledger_query_sha256: string; pdate_through: string; idate_through: string };
}

export const JOURNAL_TOTALS_SCHEMA = new Schema(
  { _id: { type: String, required: true } },
  { strict: false, versionKey: false, id: false, collection: JOURNAL_TOTALS_COLLECTION },
);

@Module({
  imports: [
    MongooseModule.forFeature([{ name: JOURNAL_TOTALS_MODEL, schema: JOURNAL_TOTALS_SCHEMA }]),
  ],
  exports: [MongooseModule],
})
export class JournalTotalsModelModule {}
