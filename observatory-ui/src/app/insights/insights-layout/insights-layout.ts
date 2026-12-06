import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map, startWith } from 'rxjs';
import { PageSection, SectionNav } from '../../shared/section-nav/section-nav';

const DATA_SECTIONS: PageSection[] = [
  { label: 'Most linked resources', icon: 'icon-chart-bar', id: 'top-h' },
  { label: 'Resources over time', icon: 'icon-chart-line', id: 'trend-h' },
  { label: 'Kinds of data', icon: 'icon-database', id: 'kinds-h' },
  { label: 'Resources and models', icon: 'icon-sitemap', id: 'res-models-h' },
];

const MODELS_SECTIONS: PageSection[] = [
  { label: 'Model families', icon: 'icon-sitemap', id: 'families-h' },
  { label: 'How models are used', icon: 'icon-cogs', id: 'use-h' },
  { label: 'Learning paradigms', icon: 'icon-lightbulb', id: 'para-h' },
  { label: 'Model types', icon: 'icon-tags', id: 'types-h' },
  { label: 'Journals', icon: 'icon-book', id: 'journals-h' },
  { label: 'Research domains', icon: 'icon-globe', id: 'domains-h' },
];

/**
 * The shell shared by /data and /models: one header band with the Data / Models switch, so the
 * navbar carries a single "Data & Models" entry, and below it a left rail of the open page's own
 * sections.
 */
@Component({
  selector: 'app-insights-layout',
  imports: [RouterLink, RouterLinkActive, RouterOutlet, SectionNav],
  templateUrl: './insights-layout.html',
  styleUrl: './insights-layout.scss',
})
export class InsightsLayout {
  private readonly router = inject(Router);

  readonly sections = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      startWith(null),
      map(() => {
        const path = this.router.url.split(/[?#]/)[0];
        if (path === '/data') return DATA_SECTIONS;
        if (path === '/models') return MODELS_SECTIONS;
        return null;
      }),
    ),
    { initialValue: null },
  );
}
