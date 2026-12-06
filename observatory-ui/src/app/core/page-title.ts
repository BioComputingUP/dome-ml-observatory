import { Injectable, inject } from '@angular/core';
import { Title } from '@angular/platform-browser';
import { RouterStateSnapshot, TitleStrategy } from '@angular/router';
import { SITE_TITLE } from './structured-data';

/**
 * Sets the document title from the route's `title`, followed by the site name. A route without a
 * title (the record page) is left alone: it sets its own once the record has loaded.
 */
@Injectable({ providedIn: 'root' })
export class PageTitle extends TitleStrategy {
  private readonly title = inject(Title);

  override updateTitle(snapshot: RouterStateSnapshot): void {
    const page = this.buildTitle(snapshot);
    if (page === undefined) return;
    this.title.setTitle(page ? `${page} · ${SITE_TITLE}` : SITE_TITLE);
  }
}
