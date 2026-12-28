import { api } from '../auth/session';

export const clashes = api + '/clashes';

export interface Contestant {
  id: string;
  title: string;
  thumbnail: string;
}

export interface Clash {
  id: number;
  channels: Contestant[];
  winners: number[];
  published: boolean;
  finishedAt: string | null;
}

export interface Result {
  id: number;
  champion: Contestant;
  size: number;
  published: boolean;
  finishedAt: string;
  displayName?: string;
  userId?: number;
}

// The first slots are the shuffled channels. Each duel consumes two consecutive
// slots and adds one winner, so even an incomplete first round needs no padding.
export function entrant(game: Clash, slot: number): number | undefined {
  const size = game.channels.length;
  return slot < size ? slot : game.winners[slot - size];
}

export function roundName(remaining: number) {
  const depth = Math.floor(Math.log2(remaining));
  return (
    ['Finale', 'Demi-finales', 'Quarts de finale', 'Huitièmes de finale'][depth] ??
    `Tour des ${2 ** (depth + 1)}`
  );
}
