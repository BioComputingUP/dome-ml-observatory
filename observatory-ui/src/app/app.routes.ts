import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    title: '',
    loadComponent: () => import('./home/home').then((m) => m.Home),
    pathMatch: 'full',
  },
  {
    path: 'search',
    title: 'Search',
    loadComponent: () => import('./search/search').then((m) => m.Search),
  },
  {
    path: 'journals',
    title: 'Journals',
    loadComponent: () => import('./journals/journals').then((m) => m.Journals),
  },
  // Data & Models: two pages under one navbar entry, switched by the tabs in InsightsLayout. A
  // pathless parent, so the URLs stay /data and /models.
  {
    path: '',
    loadComponent: () =>
      import('./insights/insights-layout/insights-layout').then((m) => m.InsightsLayout),
    children: [
      {
        path: 'data',
        title: 'Data',
        loadComponent: () => import('./insights/data-page/data-page').then((m) => m.DataPage),
      },
      {
        path: 'models',
        title: 'Models',
        loadComponent: () =>
          import('./insights/models-page/models-page').then((m) => m.ModelsPage),
      },
    ],
  },
  { path: 'data-models', redirectTo: 'data', pathMatch: 'full' },
  {
    path: 'record/:pid',
    loadComponent: () => import('./record/record').then((m) => m.RecordPage),
  },
  {
    path: 'download',
    loadComponent: () => import('./download/download-layout/download-layout').then((m) => m.DownloadLayout),
    children: [
      {
        path: '',
        pathMatch: 'full',
        title: 'Download',
        loadComponent: () =>
          import('./download/download-overview/download-overview').then((m) => m.DownloadOverview),
      },
      {
        path: 'bulk',
        title: 'Bulk download',
        loadComponent: () => import('./download/download-bulk/download-bulk').then((m) => m.DownloadBulk),
      },
      {
        path: 'api',
        title: 'API',
        loadComponent: () => import('./download/download-api/download-api').then((m) => m.DownloadApi),
      },
    ],
  },
  { path: 'api', redirectTo: '/download/api', pathMatch: 'full' },
  {
    path: 'about',
    loadComponent: () => import('./about/about-layout/about-layout').then((m) => m.AboutLayout),
    children: [
      {
        path: '',
        pathMatch: 'full',
        title: 'About',
        loadComponent: () => import('./about/about-overview/about-overview').then((m) => m.AboutOverview),
      },
      {
        path: 'processing',
        title: 'Processing history',
        loadComponent: () =>
          import('./about/about-processing/about-processing').then((m) => m.AboutProcessing),
      },
      {
        path: 'team',
        title: 'Team',
        loadComponent: () => import('./about/about-team/about-team').then((m) => m.AboutTeam),
      },
      {
        path: 'governance',
        title: 'Governance',
        loadComponent: () =>
          import('./about/about-governance/about-governance').then((m) => m.AboutGovernance),
      },
      {
        path: 'integrations',
        title: 'Integrations & standards',
        loadComponent: () =>
          import('./about/about-integrations/about-integrations').then((m) => m.AboutIntegrations),
      },
      {
        path: 'licensing',
        title: 'Licensing & citation',
        loadComponent: () => import('./about/about-licensing/about-licensing').then((m) => m.AboutLicensing),
      },
      {
        path: 'privacy',
        title: 'Privacy policy',
        loadComponent: () => import('./about/about-privacy/about-privacy').then((m) => m.AboutPrivacy),
      },
      {
        path: 'support',
        title: 'Support',
        loadComponent: () => import('./about/about-support/about-support').then((m) => m.AboutSupport),
      },
    ],
  },
  { path: 'team', redirectTo: '/about/team', pathMatch: 'full' },
  { path: 'governance', redirectTo: '/about/governance', pathMatch: 'full' },
  { path: 'integrations', redirectTo: '/about/integrations', pathMatch: 'full' },
  { path: 'licensing', redirectTo: '/about/licensing', pathMatch: 'full' },
  { path: 'privacy', redirectTo: '/about/privacy', pathMatch: 'full' },
  { path: 'support', redirectTo: '/about/support', pathMatch: 'full' },
  // /help and /faq are the addresses people type and link to from elsewhere; the page itself
  // lives under /about so it keeps the About side rail rather than standing on its own.
  { path: 'help', redirectTo: '/about/support', pathMatch: 'full' },
  { path: 'faq', redirectTo: '/about/support', pathMatch: 'full' },
  {
    path: 'news',
    title: 'News & Events',
    loadComponent: () => import('./news/news').then((m) => m.News),
  },
  {
    path: '**',
    title: 'Page not found',
    loadComponent: () => import('./not-found/not-found').then((m) => m.NotFound),
  },
];
