import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Session } from '../auth/session';
import { ClashList } from '../clash/clash-list';
import { PageContext } from '../page-context';

@Component({
  selector: 'app-profile',
  imports: [DatePipe, FormsModule, ClashList],
  templateUrl: './profile-page.html',
  styleUrl: './profile-page.scss',
})
export class ProfilePage extends PageContext {
  readonly session = inject(Session);
  readonly busy = signal(false);
  readonly error = signal('');
  displayName = this.session.user()?.displayName ?? '';

  async submit(action: 'rename' | 'logout') {
    if (this.busy()) return;
    this.error.set('');
    this.busy.set(true);
    try {
      if (action === 'logout') {
        await this.session.logout();
      } else {
        await this.session.rename(this.displayName.trim());
        this.displayName = this.displayName.trim();
        this.vm.flash('Nom d’affichage enregistré.');
      }
    } catch (error: any) {
      this.error.set(error.error?.error ?? 'Impossible de joindre le serveur. Réessayez.');
    } finally {
      this.busy.set(false);
    }
  }
}
