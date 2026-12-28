import { HttpClient } from '@angular/common/http';
import { Component, inject, input, output, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { clashes } from './clash';

@Component({
  selector: 'app-clash-visibility',
  template: `
    <button class="subtle-btn" [disabled]="busy()" (click)="toggle()">
      {{ published() ? 'Rendre privé' : 'Publier sur mon profil' }}
    </button>
    @if (failed()) {
      <span class="account-error" role="alert">Modification impossible. Réessayez.</span>
    }
  `,
  styles: `
    .subtle-btn {
      font-size: 12px;
      color: var(--ink);
    }
  `,
})
export class ClashVisibility {
  private readonly http = inject(HttpClient);
  readonly id = input.required<number>();
  readonly published = input.required<boolean>();
  readonly changed = output<boolean>();
  readonly busy = signal(false);
  readonly failed = signal(false);

  async toggle() {
    if (this.busy()) return;
    if (
      !this.published() &&
      !confirm(
        'Tous les membres de TubePick pourront voir votre nom d’affichage, toutes les chaînes de ce tournoi et vos choix. Publier cet arbre sur votre profil ?',
      )
    )
      return;
    this.busy.set(true);
    this.failed.set(false);
    try {
      const result = await firstValueFrom(
        this.http.patch<{ published: boolean }>(clashes + '/' + this.id(), {
          published: !this.published(),
        }),
      );
      this.changed.emit(result.published);
    } catch {
      this.failed.set(true);
    } finally {
      this.busy.set(false);
    }
  }
}
