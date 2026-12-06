import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  viewChild,
} from '@angular/core';

interface Node {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  accent: boolean;
}

const PRIMARY = '16, 51, 68';
const ACCENT = '246, 103, 41';
/** Two nodes closer than this are joined by a line. */
const LINK = 150;
/** Elements over which the cursor does not disturb the network: the hero's text and controls. */
const CALM_OVER = 'a, button, input, textarea, select, label, form, h1, h2, p, li';

/** The cursor lights up and pulls on nodes inside this radius. */
const REACH = 190;
/** One node per this many square pixels, up to MAX_NODES. */
const AREA_PER_NODE = 4000;
const MAX_NODES = 195;

/** A small deterministic generator, so the field looks the same on every visit. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The decorative network behind the home hero: nodes drift slowly, nearby nodes are linked, and
 * the links around the cursor light up and lean towards it.
 *
 * Cheap on purpose. One 2D canvas, at most 195 nodes, device pixel ratio capped at 2. The loop
 * stops while the hero is off screen or the tab is hidden. With `prefers-reduced-motion` it draws
 * one still frame and never animates. It is hidden on narrow screens (home.scss), and then never
 * starts. The app is zoneless, so a frame triggers no change detection.
 */
@Component({
  selector: 'app-hero-network',
  template: '<canvas #canvas aria-hidden="true"></canvas>',
  styles: `
    :host,
    canvas {
      display: block;
      width: 100%;
      height: 100%;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HeroNetwork {
  private readonly canvasRef = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroyRef = inject(DestroyRef);

  private nodes: Node[] = [];
  private width = 0;
  private height = 0;
  private pointer: { x: number; y: number } | null = null;
  private frame = 0;
  private visible = true;

  constructor() {
    afterNextRender(() => this.start());
  }

  private start(): void {
    const canvas = this.canvasRef().nativeElement;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Pointer events are read from the hero section, because the canvas sits under its content.
    const surface = this.host.nativeElement.parentElement ?? this.host.nativeElement;

    const resize = (): void => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      this.width = rect.width;
      this.height = rect.height;
      canvas.width = Math.round(rect.width * ratio);
      canvas.height = Math.round(rect.height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      this.seed();
      this.draw(ctx);
    };

    const tick = (): void => {
      this.frame = 0;
      if (!this.visible || document.hidden || this.width === 0) return;
      this.step();
      this.draw(ctx);
      this.frame = requestAnimationFrame(tick);
    };
    const run = (): void => {
      if (!still && this.frame === 0) this.frame = requestAnimationFrame(tick);
    };

    const onLeave = (): void => {
      this.pointer = null;
      if (still) this.draw(ctx);
    };
    const onMove = (event: PointerEvent): void => {
      if (event.pointerType === 'touch') return;
      // Over the hero's own text and controls the network leaves the pointer alone: nodes pulled
      // in under "Browse all papers" or the search box bunched up and made them hard to read.
      if ((event.target as Element | null)?.closest?.(CALM_OVER)) {
        onLeave();
        return;
      }
      const rect = canvas.getBoundingClientRect();
      this.pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      if (still) this.draw(ctx);
    };

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);
    const intersection = new IntersectionObserver(([entry]) => {
      this.visible = entry.isIntersecting;
      run();
    });
    intersection.observe(canvas);
    surface.addEventListener('pointermove', onMove, { passive: true });
    surface.addEventListener('pointerleave', onLeave, { passive: true });
    document.addEventListener('visibilitychange', run);

    resize();
    run();

    this.destroyRef.onDestroy(() => {
      cancelAnimationFrame(this.frame);
      resizeObserver.disconnect();
      intersection.disconnect();
      surface.removeEventListener('pointermove', onMove);
      surface.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('visibilitychange', run);
    });
  }

  private seed(): void {
    const random = mulberry32(20260907);
    const count = Math.min(MAX_NODES, Math.round((this.width * this.height) / AREA_PER_NODE));
    this.nodes = Array.from({ length: count }, (_, i) => ({
      x: random() * this.width,
      y: random() * this.height,
      vx: (random() - 0.5) * 0.3,
      vy: (random() - 0.5) * 0.3,
      r: 1.6 + random() * 1.8,
      accent: i % 9 === 0,
    }));
  }

  private step(): void {
    const pointer = this.pointer;
    for (const node of this.nodes) {
      if (pointer) {
        const dx = pointer.x - node.x;
        const dy = pointer.y - node.y;
        const distance = Math.hypot(dx, dy);
        if (distance < REACH && distance > 1) {
          const pull = (1 - distance / REACH) * 0.035;
          node.vx += (dx / distance) * pull;
          node.vy += (dy / distance) * pull;
        }
      }
      // Ease back to a slow drift, so a pulled node does not keep its speed.
      const speed = Math.hypot(node.vx, node.vy);
      if (speed > 0.22) {
        node.vx *= 0.97;
        node.vy *= 0.97;
      }
      node.x += node.vx;
      node.y += node.vy;
      if (node.x < 0 || node.x > this.width) node.vx = -node.vx;
      if (node.y < 0 || node.y > this.height) node.vy = -node.vy;
      node.x = Math.max(0, Math.min(this.width, node.x));
      node.y = Math.max(0, Math.min(this.height, node.y));
    }
  }

  private draw(ctx: CanvasRenderingContext2D): void {
    const { nodes, pointer } = this;
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.lineWidth = 1;

    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        if (distance > LINK) continue;
        const strength = 1 - distance / LINK;
        const glow = pointer ? this.near(pointer, (a.x + b.x) / 2, (a.y + b.y) / 2) : 0;
        ctx.strokeStyle =
          glow > 0
            ? `rgba(${ACCENT}, ${(0.15 + 0.55 * glow) * strength})`
            : `rgba(${PRIMARY}, ${0.26 * strength})`;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }

    for (const node of nodes) {
      const glow = pointer ? this.near(pointer, node.x, node.y) : 0;
      if (pointer && glow > 0) {
        ctx.strokeStyle = `rgba(${ACCENT}, ${0.4 * glow})`;
        ctx.beginPath();
        ctx.moveTo(node.x, node.y);
        ctx.lineTo(pointer.x, pointer.y);
        ctx.stroke();
      }
      if (node.accent) {
        ctx.fillStyle = `rgba(${ACCENT}, 0.16)`;
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.r + 5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle =
        node.accent || glow > 0.35 ? `rgba(${ACCENT}, ${0.7 + 0.3 * glow})` : `rgba(${PRIMARY}, 0.36)`;
      ctx.beginPath();
      ctx.arc(node.x, node.y, node.r + glow * 1.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** 1 at the pointer, falling to 0 at REACH. */
  private near(pointer: { x: number; y: number }, x: number, y: number): number {
    const distance = Math.hypot(pointer.x - x, pointer.y - y);
    return distance < REACH ? 1 - distance / REACH : 0;
  }
}
