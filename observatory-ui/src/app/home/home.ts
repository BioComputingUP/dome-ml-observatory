import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { catchError, of } from 'rxjs';
import { RecordsService } from '../core/records.service';
import { embedCorpusCatalog } from '../core/structured-data';
import { HeroNetwork } from '../shared/hero-network/hero-network';

@Component({
  selector: 'app-home',
  imports: [RouterLink, DecimalPipe, HeroNetwork],
  templateUrl: './home.html',
  styleUrl: './home.scss',
})
export class Home {
  private readonly records = inject(RecordsService);
  private readonly router = inject(Router);

  private readonly stats = toSignal(
    this.records.getFacetStats().pipe(catchError(() => of(null))),
    { initialValue: null },
  );

  /** Live corpus figures from GET /api/stats; null until it answers (the metric row shows '—'),
   *  never a remembered snapshot. */
  readonly corpus = computed(() => this.stats()?.corpus ?? null);

  /** Positives-scoped figures (classification: positive) -- used for metrics that should describe
   *  the actual AI/ML methods set rather than the whole screened corpus, e.g. "enriched with AI/ML
   *  detail". */
  readonly searchSpace = computed(() => this.stats()?.search_space ?? null);

  readonly query = signal('');

  constructor() {
    embedCorpusCatalog();
  }

  search(): void {
    const q = this.query().trim();
    this.router.navigate(['/search'], { queryParams: q ? { q } : {} });
  }
}
