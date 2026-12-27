import { Component, computed, input } from '@angular/core';

export function ratingLabel(score: number): string {
  if (score <= 2) return 'Flop';
  if (score <= 4) return 'Bof';
  if (score === 5) return 'Meh';
  if (score <= 7) return 'Bon';
  if (score <= 9) return 'Cool';
  return 'Masterclass';
}

@Component({
  selector: 'app-rating-badge',
  host: { '[attr.data-tier]': 'label()', '[class.rain]': 'score() === 0' },
  styleUrl: './rating-badge.scss',
  template: `
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path d="M10 1 13 7 19.5 8 14.7 12.6 15.9 19 10 16 4.1 19 5.3 12.6 0.5 8 7 7Z" />
    </svg>
    <strong>{{ score() }}/10</strong> · <span>{{ label() }}</span>
    @if (score() === 10) {
      <i aria-hidden="true"></i>
      <i aria-hidden="true"></i>
      <i aria-hidden="true"></i>
    }
  `,
})
export class RatingBadge {
  readonly score = input.required<number>();
  readonly label = computed(() => ratingLabel(this.score()));
}
