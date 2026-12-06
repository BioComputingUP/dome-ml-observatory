import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { SideNav, SideNavItem } from '../../shared/side-nav/side-nav';

/**
 * The shell shared by /data and /models: the same side rail as About and Download, so the navbar
 * carries a single "Data & Models" entry. The open page's sections are listed under it.
 */
@Component({
  selector: 'app-insights-layout',
  imports: [RouterOutlet, SideNav],
  templateUrl: './insights-layout.html',
})
export class InsightsLayout {
  readonly navItems: SideNavItem[] = [
    {
      label: 'Data',
      icon: 'icon-database',
      route: '/data',
      sections: [
        { label: 'Most linked resources', fragment: 'top-h' },
        { label: 'Resources over time', fragment: 'trend-h' },
        { label: 'Kinds of data', fragment: 'kinds-h' },
        { label: 'Resources and models', fragment: 'res-models-h' },
      ],
    },
    {
      label: 'Models',
      icon: 'icon-microchip',
      route: '/models',
      sections: [
        { label: 'Model families', fragment: 'families-h' },
        { label: 'How models are used', fragment: 'use-h' },
        { label: 'Learning paradigms', fragment: 'para-h' },
        { label: 'Model types', fragment: 'types-h' },
        { label: 'Journals', fragment: 'journals-h' },
        { label: 'Research domains', fragment: 'domains-h' },
      ],
    },
  ];
}
