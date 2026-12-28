import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { PageContext } from '../page-context';
import { Clash, clashes, entrant, roundName } from './clash';
import { ClashAvatar } from './clash-avatar';
import { ClashList } from './clash-list';
import { ClashTree } from './clash-tree';
import { ClashVisibility } from './clash-visibility';

@Component({
  selector: 'app-clash',
  changeDetection: ChangeDetectionStrategy.Default,
  imports: [ClashAvatar, ClashList, ClashTree, ClashVisibility],
  templateUrl: './clash-page.html',
  styleUrl: './clash-page.scss',
})
export class ClashPage extends PageContext {
  private readonly http = inject(HttpClient);
  readonly game = signal<Clash | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly sparks = Array.from({ length: 20 }, (_, i) => i * 18);
  readonly duel = computed(() => {
    const game = this.game();
    if (!game || game.finishedAt) return null;
    const index = game.winners.length;
    return {
      key: `${game.id}:${index}`,
      index,
      round: roundName(game.channels.length - 1 - index),
      pair: [entrant(game, 2 * index)!, entrant(game, 2 * index + 1)!],
    };
  });

  get count() {
    return this.vm.channels.filter((channel) => channel.subscribed).length;
  }

  ngOnInit() {
    void this.load();
  }

  load() {
    return this.run(() => firstValueFrom(this.http.get<Clash | null>(clashes + '/current')));
  }

  start() {
    return this.run(() => firstValueFrom(this.http.post<Clash>(clashes, {})));
  }

  async restart(game: Clash) {
    if (this.busy()) return;
    const accepted = await this.vm.confirmation.ask({
      title: 'Lancer un nouveau Clash ?',
      message:
        'Un nouveau tirage parmi vos abonnements actuels remplacera ce tournoi. Les choix en cours seront perdus.',
      action: 'Nouveau Clash',
    });
    if (!accepted) return;
    return this.run(() =>
      firstValueFrom(
        this.http.post<Clash>(clashes + '/' + game.id + '/restart', { duel: game.winners.length }),
      ),
    );
  }

  choose(game: Clash, winner: number) {
    return this.run(async () => {
      const result = await firstValueFrom(
        this.http.post<{ finishedAt: string | null }>(clashes + '/' + game.id + '/choices', {
          duel: game.winners.length,
          winner,
        }),
      );
      return { ...game, winners: [...game.winners, winner], finishedAt: result.finishedAt };
    });
  }

  async cancel(game: Clash) {
    if (this.busy()) return;
    const accepted = await this.vm.confirmation.ask({
      title: 'Abandonner ce Clash ?',
      message:
        'Tous les choix de ce tournoi seront perdus. Vos Clash terminés resteront disponibles sur votre profil.',
      action: 'Abandonner',
    });
    if (!accepted) return;
    return this.run(async () => {
      await firstValueFrom(this.http.delete(clashes + '/' + game.id));
      return null;
    });
  }

  setPublished(published: boolean) {
    this.game.update((game) => game && { ...game, published });
  }

  private async run(request: () => Promise<Clash | null>) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      this.game.set(await request());
    } catch (error) {
      this.error.set(
        error instanceof HttpErrorResponse && error.error?.error
          ? error.error.error
          : 'Impossible de vérifier la progression du tournoi.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
