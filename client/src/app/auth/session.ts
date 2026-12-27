import { HttpClient, HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { firstValueFrom, tap } from 'rxjs';

export const api = '/api';

interface Profile {
  id: number;
  displayName: string;
  email: string;
  createdAt: string;
}

@Injectable({ providedIn: 'root' })
export class Session {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private initialCheck?: Promise<void>;
  private readonly changes =
    typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('picker-session');

  constructor() {
    this.changes?.addEventListener('message', () => {
      if (this.user()) this.end('Votre session a changé dans un autre onglet.');
    });
    inject(DestroyRef).onDestroy(() => this.changes?.close());
  }
  readonly user = signal<Profile | null>(null);
  readonly message = signal('');
  readonly initials = computed(() =>
    this.user()
      ?.displayName.split(/\s+/)
      .slice(0, 2)
      .map((word) => Array.from(word)[0])
      .join('')
      .toUpperCase(),
  );

  async restore() {
    this.initialCheck ??= firstValueFrom(this.http.get<Profile>(api + '/auth/me'))
      .then((user) => this.user.set(user))
      .catch((error) => {
        if (!(error instanceof HttpErrorResponse && error.status === 401)) {
          this.message.set('Impossible de joindre le serveur. Vérifiez que l’API est démarrée.');
        }
      });
    await this.initialCheck;
    return this.user();
  }

  async useGoogle(credential: string) {
    const user = await firstValueFrom(
      this.http.post<Profile>(api + '/auth/google', { credential }),
    );
    this.user.set(user);
    this.changes?.postMessage('login');
    this.message.set('');
    try {
      if (await this.authorizeYouTube(true)) return;
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 401) return;
      await this.router.navigateByUrl('/channels?youtube=error', { replaceUrl: true });
      return;
    }
    await this.router.navigateByUrl('/dashboard', { replaceUrl: true });
  }

  async authorizeYouTube(automatic = false) {
    const authorization = await firstValueFrom(
      this.http.post<{ url: string } | null>(
        api + '/youtube/connect',
        automatic ? { automatic } : {},
      ),
    );
    if (!authorization) return false;
    window.location.assign(authorization.url);
    return true;
  }

  async rename(displayName: string) {
    const user = await firstValueFrom(this.http.patch<Profile>(api + '/profile', { displayName }));
    if (user.id === this.user()?.id) this.user.set(user);
  }

  async logout() {
    await firstValueFrom(this.http.post(api + '/auth/logout', {}));
    this.changes?.postMessage('logout');
    this.end('');
  }

  end(message: string) {
    this.user.set(null);
    this.message.set(message);
    void this.router.navigateByUrl('/login', { replaceUrl: true });
  }
}

export const requiresSession: CanActivateFn = async () => {
  const router = inject(Router);
  return (await inject(Session).restore()) ? true : router.parseUrl('/login');
};

export const guestOnly: CanActivateFn = async () => {
  const router = inject(Router);
  return (await inject(Session).restore()) ? router.parseUrl('/dashboard') : true;
};

export const sessionInterceptor: HttpInterceptorFn = (req, next) => {
  if (!req.url.startsWith(api + '/')) return next(req);
  const session = inject(Session);
  const id = session.user()?.id;
  // Detect cookies replaced by another tab before mutating a different library.
  const headers = id ? req.headers.set('X-Picker-User', String(id)) : req.headers;
  return next(req.clone({ withCredentials: true, headers })).pipe(
    tap({
      error: (error) => {
        if (id && id === session.user()?.id && error.status === 401) {
          session.end('Votre session a expiré. Veuillez vous reconnecter.');
        }
      },
    }),
  );
};
