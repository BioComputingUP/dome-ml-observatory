import { TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import { provideRouter, Router, TitleStrategy } from '@angular/router';
import { Component } from '@angular/core';
import { PageTitle } from './page-title';

@Component({ template: '' })
class Blank {}

describe('PageTitle', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: '', component: Blank, title: '' },
          { path: 'search', component: Blank, title: 'Search' },
          { path: 'record/:pid', component: Blank },
        ]),
        { provide: TitleStrategy, useClass: PageTitle },
      ],
    });
  });

  it('appends the site name to a route title, and leaves untitled routes alone', async () => {
    const router = TestBed.inject(Router);
    const title = TestBed.inject(Title);
    await router.navigateByUrl('/search');
    expect(title.getTitle()).toBe('Search · DOME Observatory');
    await router.navigateByUrl('/');
    expect(title.getTitle()).toBe('DOME Observatory');
    title.setTitle('A paper · DOME Observatory');
    await router.navigateByUrl('/record/x');
    expect(title.getTitle()).toBe('A paper · DOME Observatory');
  });
});
