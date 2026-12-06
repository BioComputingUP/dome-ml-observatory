import { Component, computed, input } from '@angular/core';
import { AiMlRecord, isEnriched } from '../../core/record.model';
import { isPreprint } from '../../core/venue';

export type BadgeTone = 'positive' | 'neutral' | 'undeterminable';

/**
 * The status strip in a record page's header: classification, access, full text, model details.
 * Search result cards carry none of it.
 *
 * A preprint counts as open access with full text: it is free to read on its server, whatever
 * Europe PMC holds. Europe PMC's two flags say whether Europe PMC has an open copy, and read false
 * for most preprints (35,470 of the 38,880 AI/ML ones on 2026-12-06).
 *
 * "Negative" is neutral grey, not red: a paper screened out is a valid outcome. "Undeterminable"
 * is amber.
 */
@Component({
  selector: 'app-status-badge',
  imports: [],
  templateUrl: './status-badge.html',
  styleUrl: './status-badge.scss',
})
export class StatusBadge {
  readonly record = input.required<AiMlRecord>();

  readonly classification = computed(() => this.record().llm_classification.classification);

  readonly classificationLabel = computed(() => {
    switch (this.classification()) {
      case 'positive':
        return 'AI/ML methods paper';
      case 'negative':
        return 'Screened out';
      case 'undeterminable':
        return 'Undeterminable';
      default:
        return 'Unclassified';
    }
  });

  readonly classificationTone = computed<BadgeTone>(() => {
    switch (this.classification()) {
      case 'positive':
        return 'positive';
      case 'undeterminable':
        return 'undeterminable';
      default:
        return 'neutral';
    }
  });

  readonly preprint = computed(() => isPreprint(this.record()));
  readonly fulltext = computed(
    () => this.preprint() || this.record().source.access.fulltext_available === true,
  );
  readonly openAccess = computed(
    () => this.preprint() || this.record().source.access.open_access === true,
  );
  readonly enriched = computed(() => isEnriched(this.record()));
}
