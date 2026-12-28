import { Component, computed, input, linkedSignal } from '@angular/core';
import { Clash, entrant, roundName } from './clash';
import { ClashAvatar } from './clash-avatar';

@Component({
  selector: 'app-clash-tree',
  imports: [ClashAvatar],
  templateUrl: './clash-tree.html',
  styleUrl: './clash-tree.scss',
})
export class ClashTree {
  readonly game = input.required<Clash>();
  readonly size = computed(() => this.game().channels.length);
  readonly root = computed(() => 2 * this.size() - 2);
  readonly focus = linkedSignal({
    source: () => this.game().id,
    computation: () => this.root(),
  });
  readonly label = computed(() => roundName(this.root() - this.focus() + 1));

  nextRound() {
    this.focus.update((slot) => this.size() + Math.floor(slot / 2));
  }

  // Keep the final and two preceding levels in view, even for thousands of subscriptions.
  readonly levels = computed(() => {
    const game = this.game();
    const size = this.size();
    let slots = [this.focus()];
    const levels = [];
    for (let depth = 0; depth < 3; depth++) {
      levels.push(
        slots.map((slot) => {
          if (slot < 0) return null;
          const index = entrant(game, slot);
          const parent = size + Math.floor(slot / 2);
          return {
            slot,
            channel: index === undefined ? undefined : game.channels[index],
            won: index !== undefined && (slot === this.root() || entrant(game, parent) === index),
            expandable: depth > 0 && slot >= size,
            children: depth < 2 && slot >= size,
          };
        }),
      );
      if (slots.every((slot) => slot < size)) break;
      slots = slots.flatMap((slot) =>
        slot < size ? [-1, -1] : [2 * (slot - size), 2 * (slot - size) + 1],
      );
    }
    return levels;
  });
}
