import { Component, input } from '@angular/core';

export type RatingSummary = { average: number | null; count: number };
const format = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });

@Component({
  selector: 'app-community-rating',
  template: `
    @if (summary(); as stats) {
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        aria-hidden="true"
      >
        <circle cx="9" cy="8" r="3.5" />
        <path d="M2 21v-2a7 5 0 0 1 14 0v2M16 5a3.5 3.5 0 0 1 0 7m2 3q4 1 4 5v1" />
      </svg>
      @if (stats.average != null) {
        Moyenne <strong>{{ format.format(stats.average) }}/10</strong>
        <span>· {{ stats.count }} vote{{ stats.count > 1 ? 's' : '' }}</span>
      } @else {
        Aucun vote
      }
    }
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 4px;
      font-size: 11px;
      color: color-mix(in srgb, var(--ink) 50%, var(--muted));
    }
    svg {
      width: 15px;
      height: 15px;
    }
    strong {
      color: var(--ink);
      font-variant-numeric: tabular-nums;
    }
  `,
})
export class CommunityRating {
  readonly summary = input.required<RatingSummary | undefined>();
  protected readonly format = format;
}
