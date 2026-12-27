import { HttpClient } from '@angular/common/http';
import {
  Component,
  DestroyRef,
  ElementRef,
  Injectable,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { api, Session } from './session';

interface GoogleConfig {
  clientId: string | null;
  nonce: string;
}

interface GoogleIdentity {
  initialize(options: {
    client_id: string;
    nonce: string;
    callback: (response: { credential: string }) => void;
  }): void;
  renderButton(
    element: HTMLElement,
    options: { type: string; text: string; locale: string; width: number },
  ): void;
}

declare global {
  interface Window {
    google?: { accounts: { id: GoogleIdentity } };
  }
}

@Injectable({ providedIn: 'root' })
export class GoogleIdentityService {
  private readonly http = inject(HttpClient);
  private script?: Promise<GoogleIdentity>;
  private nonce?: string;
  onCredential?: (credential: string) => void;

  private loadScript() {
    return new Promise<GoogleIdentity>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client?hl=fr';
      script.async = true;
      script.referrerPolicy = 'no-referrer-when-downgrade';
      script.onload = () => {
        const id = window.google?.accounts?.id;
        if (id) resolve(id);
        else reject(new Error('Google Identity Services unavailable'));
      };
      script.onerror = reject;
      document.head.appendChild(script);
    });
  }

  async load() {
    const { clientId, nonce } = await firstValueFrom(
      this.http.get<GoogleConfig>(api + '/auth/google/config'),
    );
    if (!clientId) return null;
    this.script ??= this.loadScript();
    const id = await this.script;
    if (this.nonce !== nonce) {
      id.initialize({
        client_id: clientId,
        nonce,
        callback: ({ credential }) => this.onCredential?.(credential),
      });
      this.nonce = nonce;
    }
    return id;
  }
}

@Component({
  selector: 'app-google-button',
  templateUrl: './google-button.html',
  styleUrl: './google-button.scss',
})
export class GoogleButton {
  private readonly google = inject(GoogleIdentityService);
  readonly session = inject(Session);
  private readonly destroy = inject(DestroyRef);
  private readonly button = viewChild.required<ElementRef<HTMLElement>>('button');
  readonly busy = signal(false);
  readonly ready = signal(false);
  readonly error = signal('');

  async ngAfterViewInit() {
    try {
      const id = await this.google.load();
      if (this.destroy.destroyed) return;
      if (!id) {
        this.error.set('La connexion Google n’est pas configurée sur ce serveur.');
        return;
      }
      this.google.onCredential = (credential) => void this.submit(credential);
      this.destroy.onDestroy(() => {
        this.google.onCredential = undefined;
      });
      const element = this.button().nativeElement;
      id.renderButton(element, {
        type: 'standard',
        text: 'continue_with',
        locale: 'fr',
        width: Math.min(400, element.clientWidth || 260),
      });
      this.ready.set(true);
    } catch {
      this.error.set('Connexion Google indisponible. Actualisez la page pour réessayer.');
    }
  }

  private async submit(credential: string) {
    if (this.busy() || this.destroy.destroyed) return;
    this.busy.set(true);
    this.error.set('');
    this.session.message.set('');
    try {
      await this.session.useGoogle(credential);
    } catch (error: any) {
      this.error.set(error.error?.error ?? 'Connexion Google impossible. Réessayez.');
    } finally {
      if (!this.destroy.destroyed) this.busy.set(false);
    }
  }
}
