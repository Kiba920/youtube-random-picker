import { Component, DestroyRef, inject, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { api, Session } from '../auth/session';
import { Confirmation } from '../confirmation';

type SyncState = {
  configured: boolean;
  connected: boolean;
  imported: boolean;
  phase: 'idle' | 'subscriptions' | 'videos' | 'done' | 'error';
  completed?: number;
  importedVideos?: number;
  failed?: number;
  total?: number;
  message?: string;
  diagnostic?: { operation: string; status: number; reason?: string };
  lastSync: string | null;
};

@Component({
  selector: 'app-subscriptions',
  imports: [DatePipe],
  templateUrl: './subscriptions.html',
  styleUrl: './subscriptions.scss',
})
export class Subscriptions {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly session = inject(Session);
  private readonly confirmation = inject(Confirmation);
  private readonly destroy = inject(DestroyRef);
  private timer?: number;
  readonly page = input.required<string>();
  readonly changed = output<boolean>();
  readonly state = signal<SyncState | null>(null);
  readonly busy = signal(false);
  readonly offline = signal(false);
  readonly error = signal('');
  readonly dismissed = signal(false);
  readonly count = new Intl.NumberFormat('fr-FR');

  ngOnInit() {
    const result = this.router.parseUrl(this.router.url).queryParams['youtube'];
    if (result) {
      const errors: Record<string, string> = {
        denied: 'Accès YouTube refusé. Vous pouvez toujours ajouter des chaînes manuellement.',
        account: 'Sélectionnez le même compte Google que pour votre connexion à TubePick.',
        expired: 'La demande a expiré. Relancez l’autorisation.',
        error: 'Autorisation YouTube impossible. Vérifiez la configuration Google et réessayez.',
      };
      this.error.set(errors[result] ?? '');
      void this.router.navigate([], {
        queryParams: { youtube: null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
    }
    this.destroy.onDestroy(() => window.clearTimeout(this.timer));
    void this.refresh(result === 'connected');
  }

  private async refresh(force = false) {
    const previous = this.state();
    try {
      const status = await firstValueFrom(this.http.get<SyncState>(api + '/youtube/status'));
      if (this.destroy.destroyed) return;
      this.offline.set(false);
      this.state.set(status);
      const running = status.phase === 'subscriptions' || status.phase === 'videos';
      const progressed =
        previous?.phase !== status.phase ||
        previous?.completed !== status.completed ||
        previous?.importedVideos !== status.importedVideos;
      if (
        force ||
        (progressed &&
          (previous ||
            status.phase === 'videos' ||
            status.phase === 'done' ||
            status.phase === 'error'))
      )
        this.changed.emit(!running);
      if (running) this.timer = window.setTimeout(() => void this.refresh(), 2000);
    } catch {
      this.offline.set(true);
    }
  }

  async action(kind: 'connect' | 'sync' | 'disconnect' | 'retry') {
    if (this.busy()) return;
    if (kind === 'disconnect') {
      const accepted = await this.confirmation.ask({
        title: 'Dissocier YouTube ?',
        message:
          'La synchronisation s’arrêtera et les chaînes importées seront retirées de TubePick. Vos ajouts manuels et votre historique seront conservés.',
        action: 'Dissocier YouTube',
      });
      if (!accepted) return;
    }
    this.busy.set(true);
    this.error.set('');
    try {
      if (kind === 'connect') {
        await this.session.authorizeYouTube();
        return;
      }
      if (kind === 'disconnect')
        await firstValueFrom(this.http.delete(api + '/youtube/connection'));
      if (kind === 'sync') await firstValueFrom(this.http.post(api + '/youtube/sync', {}));
      await this.refresh(true);
    } catch {
      this.error.set('Opération impossible. Réessayez dans quelques instants.');
    } finally {
      this.busy.set(false);
    }
  }
}
