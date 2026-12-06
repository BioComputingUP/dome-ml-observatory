import { Component, DestroyRef, afterNextRender, inject, input, signal } from '@angular/core';

export interface PageSection {
  label: string;
  icon: string;
  /** The id of the heading the link scrolls to. */
  id: string;
}

/** How far below the top of the viewport a heading counts as the one being read. */
const READING_LINE = 160;

/**
 * A page's own sections in a left rail, styled like SideNav (which moves between pages). Clicking
 * scrolls to the section; the section being read is highlighted. On a narrow screen the rail
 * becomes a wrapping bar of links above the content, as SideNav's does.
 */
@Component({
  selector: 'app-section-nav',
  templateUrl: './section-nav.html',
  styleUrl: './section-nav.scss',
})
export class SectionNav {
  readonly sections = input.required<PageSection[]>();
  readonly ariaLabel = input<string>('On this page');
  readonly active = signal<string | null>(null);

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      let frame = 0;
      const onScroll = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => this.track());
      };
      window.addEventListener('scroll', onScroll, { passive: true });
      destroyRef.onDestroy(() => {
        cancelAnimationFrame(frame);
        window.removeEventListener('scroll', onScroll);
      });
      this.track();
    });
  }

  go(event: Event, id: string): void {
    const target = document.getElementById(id);
    if (!target) return;
    event.preventDefault();
    // Optional call: jsdom, which the specs run in, has no scrollIntoView.
    target.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    this.active.set(id);
  }

  /** The last section whose heading has passed the reading line; the first until one has. */
  private track(): void {
    let current: string | null = null;
    for (const s of this.sections()) {
      const el = document.getElementById(s.id);
      if (!el) continue;
      if (current === null || el.getBoundingClientRect().top <= READING_LINE) current = s.id;
    }
    this.active.set(current);
  }
}
