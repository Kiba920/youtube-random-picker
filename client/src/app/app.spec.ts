import { Root } from './root';
import { Session, sessionInterceptor, api } from './auth/session';
import { ProfilePage } from './profile/profile-page';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { By } from '@angular/platform-browser';
import { App } from './app';
import { routes } from './app.routes';
import { provideRouter } from '@angular/router';
import { DrawPage } from './draw/draw-page';
import { vi } from 'vitest';

describe('App', () => {
  let http: HttpTestingController;
  let originalYoutubeApi: Window['YT'];
  let reportPlayerError: (data: number) => void;
  let reportPlayerReady: (state: number) => void;
  let changePlayerState: (data: number) => void;

  // jsdom provides the dialog element but not its modal methods.
  const dialogs = HTMLDialogElement.prototype;
  const mockDialogs = !dialogs.showModal;
  beforeAll(() => {
    if (!mockDialogs) return;
    dialogs.showModal = function () {
      this.open = true;
      this.querySelector<HTMLElement>('[autofocus]')?.focus();
    };
    dialogs.close = function () {
      this.open = false;
    };
  });
  afterAll(() => {
    if (!mockDialogs) return;
    Reflect.deleteProperty(dialogs, 'showModal');
    Reflect.deleteProperty(dialogs, 'close');
  });

  async function answerDialog(action: string) {
    await expect.poll(() => document.querySelector('app-confirmation dialog[open]')).toBeTruthy();
    const buttons = document.querySelectorAll<HTMLButtonElement>('app-confirmation button');
    const button = Array.from(buttons).find((item) => item.textContent.trim() === action);
    expect(button).toBeDefined();
    button!.click();
    await Promise.resolve();
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Root],
      providers: [
        provideHttpClient(withInterceptors([sessionInterceptor])),
        provideHttpClientTesting(),
        provideRouter(routes),
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    originalYoutubeApi = window.YT;
    window.YT = {
      PlayerState: { PLAYING: 1 },
      Player: class {
        private state = -1;
        constructor(_element: HTMLElement, options: any) {
          reportPlayerError = (data) => options.events.onError({ data, target: this });
          reportPlayerReady = (state) => {
            this.state = state;
            options.events.onReady({ target: this });
          };
          changePlayerState = (data) => options.events.onStateChange({ data, target: this });
        }
        getPlayerState() {
          return this.state;
        }
        destroy() {}
      },
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    http.verify();
    window.YT = originalYoutubeApi;
  });

  const user = {
    id: 8,
    displayName: 'Léa Bernard',
    email: 'lea@example.com',
    createdAt: '2026-01-02T00:00:00Z',
  };

  async function open(path: string, loggedIn: boolean, google = false) {
    const fixture = TestBed.createComponent(Root);
    fixture.autoDetectChanges();
    const session = TestBed.inject(Session).restore();
    const request = http.expectOne(api + '/auth/me');
    expect(request.request.withCredentials).toBe(true);
    if (loggedIn) request.flush(user);
    else request.flush({}, { status: 401, statusText: 'Unauthorized' });
    await session;
    await TestBed.inject(Router).navigateByUrl(path);
    fixture.detectChanges();
    if (!loggedIn && !google) http.expectOne(api + '/auth/google/config').flush({ clientId: null });
    return fixture;
  }

  async function fixtureWithLoadedData() {
    const fixture = await open('/dashboard', true);
    http.expectOne('/api/channels').flush([]);

    http.expectOne('/api/draws').flush([]);
    http
      .expectOne('/api/stats')
      .flush({ total: 3, unwatched: 2, watched: 1, ignored: 0, draws: 4 });
    await expect.poll(() => fixture.nativeElement.querySelector('.initial-loader')).toBeNull();
    http
      .expectOne(api + '/youtube/status')
      .flush({ configured: true, connected: false, phase: 'idle' });
    return { fixture, app: fixture.debugElement.query(By.directive(App)).componentInstance as App };
  }

  it('redirects guests to Google sign-in before loading any library', async () => {
    const fixture = await open('/profile', false);
    await fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/login');
    expect(document.title).toBe('Connexion · TubePick');
    expect(fixture.nativeElement.querySelector('.brand')?.textContent).toContain('TubePick');
    expect(fixture.nativeElement.querySelector('.shell')).toBeNull();
    expect(fixture.nativeElement.querySelector('form')).toBeNull();
    await expect
      .poll(() => fixture.nativeElement.textContent)
      .toContain('La connexion Google n’est pas configurée');
  });

  it('redirects old registration links to the same login page', async () => {
    const fixture = await open('/register', false);
    await fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/login');
    expect(fixture.nativeElement.querySelector('input')).toBeNull();
  });

  it('signs in with Google and shows the profile without a password form', async () => {
    const fixture = await open('/login', false, true);
    const clientId = 'test.apps.googleusercontent.com';
    const originalGoogle = window.google;
    let callback: (response: { credential: string }) => void;
    let script: HTMLScriptElement | null = null;
    try {
      window.google = {
        accounts: {
          id: {
            initialize(options) {
              expect(options.client_id).toBe(clientId);
              expect(options.nonce).toBe('browser-nonce');
              callback = options.callback;
            },
            renderButton(element) {
              element.textContent = 'Google';
            },
          },
        },
      };
      http.expectOne(api + '/auth/google/config').flush({ clientId, nonce: 'browser-nonce' });
      await Promise.resolve();
      script = document.querySelector('script[src^="https://accounts.google.com/gsi/client"]');
      script!.dispatchEvent(new Event('load'));
      await expect
        .poll(() => fixture.nativeElement.querySelector('.google-target')?.textContent)
        .toBe('Google');
      callback!({ credential: 'from-google' });
      const request = http.expectOne(api + '/auth/google');
      expect(request.request.body).toEqual({ credential: 'from-google' });
      expect(request.request.withCredentials).toBe(true);
      request.flush(user);
      await Promise.resolve();
      const authorization = http.expectOne({ method: 'POST', url: api + '/youtube/connect' });
      expect(authorization.request.body).toEqual({ automatic: true });
      expect(authorization.request.headers.get('X-Picker-User')).toBe('8');
      authorization.flush(null, { status: 204, statusText: 'No Content' });
      await expect.poll(() => TestBed.inject(Router).url).toBe('/dashboard');
      fixture.detectChanges();
      http.expectOne(api + '/channels').flush([]);

      http.expectOne(api + '/draws').flush([]);
      http
        .expectOne(api + '/stats')
        .flush({ total: 0, watched: 0, unwatched: 0, ignored: 0, draws: 0 });
      await expect
        .poll(() => fixture.nativeElement.querySelector('app-subscriptions'))
        .toBeTruthy();
      http
        .expectOne(api + '/youtube/status')
        .flush({ configured: true, connected: false, phase: 'idle' });
      await expect
        .poll(() => fixture.nativeElement.textContent)
        .toContain('Importer mes abonnements');
      await TestBed.inject(Router).navigateByUrl('/profile');
      await expect.poll(() => fixture.nativeElement.textContent).toContain('Compte Google associé');
      http.expectOne(api + '/clashes/mine').flush([]);
      expect(fixture.nativeElement.querySelector('input[type=password]')).toBeNull();
    } finally {
      window.google = originalGoogle;
      script?.remove();
    }
  });

  it('opens the YouTube authorization URL directly after signing in', async () => {
    const previousUrl = window.location.href;
    const session = TestBed.inject(Session);
    const signIn = session.useGoogle('from-google');
    http.expectOne(api + '/auth/google').flush(user);
    await Promise.resolve();
    http.expectOne(api + '/youtube/connect').flush({ url: '#youtube-consent' });
    try {
      await signIn;
      expect(window.location.hash).toBe('#youtube-consent');
      expect(TestBed.inject(Router).url).toBe('/');
    } finally {
      window.history.replaceState(window.history.state, '', previousUrl);
    }
  });

  it('edits the profile and removes the workspace on logout', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    app.go('profile');
    await expect.poll(() => fixture.nativeElement.querySelector('.identity')).toBeTruthy();
    http.expectOne(api + '/clashes/mine').flush([]);
    http.expectNone(api + '/auth/google/config');
    await fixture.whenStable();
    const profile = fixture.debugElement.query(By.directive(ProfilePage))
      .componentInstance as ProfilePage;
    expect(fixture.nativeElement.textContent).toContain(user.email);
    profile.displayName = 'Alex';
    const rename = profile.submit('rename');
    const req = http.expectOne(api + '/profile');
    expect(req.request.headers.get('X-Picker-User')).toBe('8');
    expect(req.request.body).toEqual({ displayName: 'Alex' });
    req.flush({ ...user, displayName: 'Alex' });
    await rename;
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.top-actions .avatar').textContent.trim()).toBe(
      'A',
    );
    const logout = profile.submit('logout');
    http.expectOne(api + '/auth/logout').flush(null);
    await logout;
    await expect.poll(() => TestBed.inject(Router).url).toBe('/login');
    fixture.detectChanges();
    http.expectOne(api + '/auth/google/config').flush({ clientId: null });
    await fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/login');
    expect(fixture.nativeElement.querySelector('.shell')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain(user.email);
  });

  it('closes the workspace when a session expires', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    const loading = app.filtersChanged();
    http.expectOne(api + '/videos?offset=0').flush({}, { status: 401, statusText: 'Unauthorized' });
    await loading;
    await expect.poll(() => TestBed.inject(Router).url).toBe('/login');
    fixture.detectChanges();
    http.expectOne(api + '/auth/google/config').flush({ clientId: null });
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.shell')).toBeNull();
    expect(TestBed.inject(Router).url).toBe('/login');
  });

  it('renders the dashboard after its initial requests finish', async () => {
    const { fixture } = await fixtureWithLoadedData();
    await fixture.whenStable();
    expect(document.title).toBe('Vue d’ensemble · TubePick');
    expect(fixture.nativeElement.querySelector('.sidebar .brand')?.textContent).toContain(
      'TubePick',
    );
    expect(fixture.nativeElement.querySelector('.version')?.textContent).toContain('TubePick');
    expect(fixture.nativeElement.querySelector('h1')?.textContent).toContain('Bonjour');
    expect(fixture.nativeElement.querySelector('.initial-loader')).toBeNull();
  });

  const contestants = ['Alpha', 'Bêta', 'Gamma'].map((title) => ({
    id: title,
    title,
    thumbnail: '',
  }));
  const clash = { id: 42, channels: contestants, winners: [], finishedAt: null, published: false };
  const finishedAt = '2026-03-01T10:00:00Z';

  it('starts Clash with subscriptions only and resumes the final without replaying duels', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    const router = TestBed.inject(Router);
    const page = fixture.nativeElement as HTMLElement;
    app.channels = contestants.map((channel, i) => ({
      ...channel,
      subscribed: i === 0,
      drawEnabled: false,
      video_count: 0,
      synced_at: null,
    }));
    await router.navigateByUrl('/clash');
    fixture.detectChanges();
    http.expectOne('/api/clashes/current').flush(null);
    http.expectOne('/api/clashes/community').flush([]);
    await fixture.whenStable();
    expect(page.textContent).toContain('Importez au moins deux');
    const refresh = app.loadChannels();
    http
      .expectOne('/api/channels')
      .flush(app.channels.map((channel) => ({ ...channel, subscribed: true })));
    await refresh;
    await fixture.whenStable();
    page.querySelector<HTMLButtonElement>('.intro .primary')!.click();
    http.expectOne({ method: 'POST', url: '/api/clashes' }).flush(clash);
    await fixture.whenStable();
    expect(page.querySelector('.fight')?.textContent).toContain('Bêta');
    const first = page.querySelector<HTMLButtonElement>('.fighter')!;
    first.click();
    first.click();
    const choice = http.expectOne('/api/clashes/42/choices');
    expect(choice.request.body).toEqual({ duel: 0, winner: 0 });
    expect(choice.request.headers.get('X-Picker-User')).toBe('8');
    choice.flush({ finishedAt: null });
    await fixture.whenStable();
    await router.navigateByUrl('/dashboard');
    await router.navigateByUrl('/clash');
    fixture.detectChanges();
    http.expectOne('/api/clashes/current').flush({ ...clash, winners: [0] });
    http.expectOne('/api/clashes/community').flush([]);
    await fixture.whenStable();
    expect(page.querySelector('.round')?.textContent).toContain('Finale');
    expect(page.querySelector('.fight')?.textContent).not.toContain('Bêta');
    page.querySelector<HTMLButtonElement>('.fighter')!.click();
    const final = http.expectOne('/api/clashes/42/choices');
    expect(final.request.body).toEqual({ duel: 1, winner: 2 });
    final.flush({ finishedAt });
    await fixture.whenStable();
    expect(page.querySelector('.victory h2')?.textContent).toContain('Gamma');
    expect(page.querySelectorAll('.burst').length).toBeGreaterThan(0);
    expect(page.querySelector('.tree')?.textContent).toContain('Bêta');
    page.querySelector<HTMLButtonElement>('app-clash-visibility button')!.click();
    await answerDialog('Publier');
    const publication = http.expectOne({ method: 'PATCH', url: '/api/clashes/42' });
    expect(publication.request.body).toEqual({ published: true });
    publication.flush({ published: true });
    await fixture.whenStable();
    expect(page.textContent).toContain('Rendre privé');
  });

  it('confirms a new Clash mid-tournament and keeps the current duel if the draw fails', async () => {
    const { fixture } = await fixtureWithLoadedData();
    const page = fixture.nativeElement as HTMLElement;
    await TestBed.inject(Router).navigateByUrl('/clash');
    fixture.detectChanges();
    http.expectOne('/api/clashes/current').flush({ ...clash, winners: [0] });
    http.expectOne('/api/clashes/community').flush([]);
    await fixture.whenStable();
    const restart = page.querySelector<HTMLButtonElement>('.controls .primary')!;
    const url = '/api/clashes/42/restart';
    restart.click();
    await answerDialog('Annuler');
    await fixture.whenStable();
    http.expectNone(url);
    restart.click();
    await answerDialog('Nouveau Clash');
    http
      .expectOne(url)
      .flush({ error: 'Abonnements insuffisants.' }, { status: 400, statusText: 'Bad Request' });
    await fixture.whenStable();
    expect(page.textContent).toContain('Abonnements insuffisants.');
    expect(page.querySelector('.round')?.textContent).toContain('Finale');
    restart.click();
    restart.click();
    await answerDialog('Nouveau Clash');
    const request = http.expectOne({ method: 'POST', url });
    expect(request.request.body).toEqual({ duel: 1 });
    request.flush({ ...clash, id: 43 });
    await fixture.whenStable();
    expect(page.querySelector('.round')?.textContent).toContain('Duel 1 / 2');
    expect(page.querySelector('.fight')?.textContent).toContain('Bêta');
    page.querySelector<HTMLButtonElement>('.fighter')!.click();
    http.expectOne('/api/clashes/43/choices').flush({ finishedAt: null });
    await fixture.whenStable();
  });

  it('cancels Clash abandonment on Escape or backdrop and only deletes on confirmation', async () => {
    const { fixture } = await fixtureWithLoadedData();
    const page = fixture.nativeElement as HTMLElement;
    await TestBed.inject(Router).navigateByUrl('/clash');
    fixture.detectChanges();
    http.expectOne('/api/clashes/current').flush(clash);
    http.expectOne('/api/clashes/community').flush([]);
    await fixture.whenStable();
    const abandon = page.querySelector<HTMLButtonElement>('.controls .text-btn')!;
    const selector = 'app-confirmation dialog[open]';
    for (const event of ['cancel', 'click']) {
      abandon.click();
      await fixture.whenStable();
      const dialog = page.querySelector<HTMLDialogElement>(selector)!;
      expect(dialog.textContent).toContain('Abandonner ce Clash ?');
      expect(document.activeElement).toBe(dialog.querySelector('.subtle-btn'));
      dialog.dispatchEvent(new Event(event, { cancelable: true }));
      await fixture.whenStable();
      expect(page.querySelector(selector)).toBeNull();
      http.expectNone('/api/clashes/42');
    }
    abandon.click();
    await answerDialog('Abandonner');
    http.expectOne({ method: 'DELETE', url: '/api/clashes/42' }).flush(null);
    await fixture.whenStable();
    expect(page.querySelector('.intro')).toBeTruthy();
  });

  it('dismisses pending confirmations on navigation and keeps channel and video data intact', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    const removal = app.remove({
      ...contestants[0],
      drawEnabled: true,
      subscribed: false,
      video_count: 1,
      synced_at: null,
    });
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('app-confirmation').textContent).toContain('Alpha');
    await TestBed.inject(Router).navigateByUrl('/channels');
    await removal;
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('app-confirmation')).toBeNull();
    const reset = app.reset();
    await answerDialog('Annuler');
    await reset;
    http.expectNone('/api/channels/Alpha');
    http.expectNone('/api/videos/reset');
  });

  it('opens a shared bracket without exposing account settings', async () => {
    const { fixture } = await fixtureWithLoadedData();
    await TestBed.inject(Router).navigateByUrl('/profile/12');
    fixture.detectChanges();
    http.expectOne('/api/clashes/profiles/12').flush([
      {
        id: 42,
        displayName: 'Laurent',
        size: 3,
        champion: contestants[2],
        published: true,
        finishedAt,
      },
    ]);
    await fixture.whenStable();
    const page = fixture.nativeElement as HTMLElement;
    expect(page.querySelector('h1')?.textContent).toContain('Laurent');
    expect(page.querySelector('.account-form, app-clash-visibility')).toBeNull();
    page.querySelector<HTMLButtonElement>('.summary-row button')!.click();
    fixture.detectChanges();
    http
      .expectOne('/api/clashes/42')
      .flush({ ...clash, winners: [0, 2], finishedAt, published: true });
    await fixture.whenStable();
    expect(page.querySelectorAll('.tree .node')).toHaveLength(5);
  });

  it('shows a newly added channel without a page refresh', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    await fixture.whenStable();
    app.go('channels');
    app.channelInput = 'https://youtube.com/@example';
    const adding = app.addChannel();

    http.expectOne({ method: 'POST', url: '/api/channels' }).flush({});
    await Promise.resolve();
    http.expectOne('/api/channels').flush([
      {
        id: 'UCexample',
        title: 'Example Channel',
        thumbnail: '',
        video_count: 1,
        synced_at: null,
      },
    ]);

    http.expectOne('/api/draws').flush([]);
    http
      .expectOne('/api/stats')
      .flush({ total: 1, unwatched: 1, watched: 0, ignored: 0, draws: 0 });
    await adding;
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Example Channel');
    expect(TestBed.inject(Router).url).toBe('/channels');
  });

  it('returns to channels after consent and updates the library while videos sync', async () => {
    const fixture = await open('/channels?youtube=connected', true);
    const stats = { total: 0, drawable: 0, watched: 0, unwatched: 0, ignored: 0, draws: 0 };
    http.expectOne(api + '/channels').flush([]);
    http.expectOne(api + '/draws').flush([]);
    http.expectOne(api + '/stats').flush(stats);
    await expect.poll(() => fixture.nativeElement.querySelector('app-subscriptions')).toBeTruthy();
    http.expectOne(api + '/youtube/status').flush({
      configured: true,
      connected: true,
      phase: 'videos',
      completed: 3,
      importedVideos: 4,
      total: 12,
    });
    await expect.poll(() => TestBed.inject(Router).url).toBe('/channels');
    http.expectOne(api + '/channels').flush([]);
    http.expectOne(api + '/stats').flush({ ...stats, total: 4, unwatched: 4, drawable: 4 });
    await expect.poll(() => fixture.nativeElement.querySelector('progress')?.value).toBe(3);
    expect(fixture.nativeElement.querySelector('.import-count').textContent).toContain(
      '4 vidéos ajoutées',
    );
    await TestBed.inject(Router).navigateByUrl('/draw');
    await expect
      .poll(() => fixture.nativeElement.querySelector('.draw-button')?.disabled)
      .toBe(false);
    fixture.destroy();
  });

  it('shows the YouTube operation and error code when synchronization fails', async () => {
    const fixture = await open('/channels', true);
    const stats = { total: 0, drawable: 0, watched: 0, unwatched: 0, ignored: 0, draws: 0 };
    http.expectOne(api + '/channels').flush([]);
    http.expectOne(api + '/draws').flush([]);
    http.expectOne(api + '/stats').flush(stats);
    await expect.poll(() => fixture.nativeElement.querySelector('app-subscriptions')).toBeTruthy();
    http.expectOne(api + '/youtube/status').flush({
      configured: true,
      connected: true,
      phase: 'error',
      importedVideos: 0,
      message: 'YouTube a refusé la requête.',
      diagnostic: { operation: 'playlistItems', status: 403, reason: 'forbidden' },
    });
    await expect.poll(() => fixture.nativeElement.textContent).toContain('playlistItems.list');
    http.expectOne(api + '/channels').flush([]);
    http.expectOne(api + '/stats').flush(stats);
    expect(fixture.nativeElement.textContent).toContain('HTTP 403');
    expect(fixture.nativeElement.textContent).toContain('forbidden');
    expect(fixture.nativeElement.querySelector('.import-count')).toBeNull();
  });

  it('keeps excluded subscriptions in the library and out of draws', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    await TestBed.inject(Router).navigateByUrl('/channels');
    const channel = {
      id: 'three',
      title: 'Three',
      thumbnail: '',
      video_count: 2,
      synced_at: null,
      drawEnabled: true,
      subscribed: true,
    };
    app.channels = [channel];
    app.drawChannel = 'three';
    app.selectedChannel = 'three';
    fixture.detectChanges();
    const toggle = fixture.nativeElement.querySelector('[role=switch]');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    toggle.click();
    const change = http.expectOne({ method: 'PATCH', url: api + '/channels/three' });
    expect(change.request.body).toEqual({ drawEnabled: false });
    change.flush(null);
    await Promise.resolve();
    http.expectOne(api + '/channels').flush([{ ...channel, drawEnabled: false }]);
    http.expectOne(api + '/stats').flush({ ...app.stats, drawable: 0 });
    await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false');
    expect(app.drawChannels).toEqual([]);
    expect(app.drawChannel).toBe('');
    expect(app.selectedChannel).toBe('three');
  });

  it('shows additional videos in batches', async () => {
    const { app } = await fixtureWithLoadedData();
    const page = Array.from({ length: 61 }, (_, id) => ({ id: String(id) }));
    const first = app.filtersChanged();
    http.expectOne(api + '/videos?offset=0').flush(page);
    await first;
    expect(app.moreVideos).toBe(true);
    expect(app.videos).toHaveLength(60);
    const next = app.filtersChanged(true);
    http.expectOne(api + '/videos?offset=60').flush(page.slice(60));
    await next;
    expect(app.moreVideos).toBe(false);
    expect(app.videos).toHaveLength(61);
  });

  it.each([
    { layout: 'desktop', mobile: false, reducedMotion: false, scrollBehavior: undefined },
    { layout: 'mobile', mobile: true, reducedMotion: false, scrollBehavior: 'smooth' },
    {
      layout: 'mobile (reduced motion)',
      mobile: true,
      reducedMotion: true,
      scrollBehavior: 'instant',
    },
  ])('shows the completed draw on $layout', async ({ mobile, reducedMotion, scrollBehavior }) => {
    const { fixture, app } = await fixtureWithLoadedData();
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 740px)' ? mobile : reducedMotion,
    }));
    app.go('draw');
    await fixture.whenStable();
    expect(fixture.debugElement.query(By.directive(DrawPage))?.componentInstance.vm).toBe(app);
    const resultPanel: HTMLElement = fixture.nativeElement.querySelector('.result-panel');
    const scrollToResult = vi.fn(() => {
      expect(resultPanel.querySelector('.result-video')).toBeTruthy();
      expect(fixture.nativeElement.querySelector('.spin-overlay')).toBeNull();
    });
    resultPanel.scrollIntoView = scrollToResult;
    const drawing = app.draw();
    const candidates = http.expectOne(
      (request) =>
        request.url.startsWith('/api/videos') && request.url.includes('status=unwatched'),
    );
    expect(candidates.request.url).toContain('drawOnly=true');
    candidates.flush([
      {
        id: 'video-1',
        title: 'A new video',
        thumbnail: '',
        publishedAt: '2026-01-01T00:00:00Z',
        durationSeconds: 60,
        status: 'unwatched',
        channelIds: [],
      },
    ]);
    await Promise.resolve();
    const drawRequest = http.expectOne({ method: 'POST', url: '/api/draw' });
    expect(drawRequest.request.body.includeWatched).toBe(false);
    drawRequest.flush({
      id: 'video-1',
      title: 'A new video',
      thumbnail: '',
      publishedAt: '2026-01-01T00:00:00Z',
      durationSeconds: 60,
      status: 'unwatched',
      channelIds: [],
    });
    await Promise.resolve();
    http.expectOne('/api/draws').flush([]);
    http
      .expectOne('/api/stats')
      .flush({ total: 1, unwatched: 1, watched: 0, ignored: 0, draws: 1 });
    await drawing;
    await fixture.whenStable();

    expect(app.carouselItems[app.carouselWinnerIndex]?.video.title).toBe('A new video');
    expect(app.carouselWinnerIndex).toBeGreaterThan(0);
    expect(app.carouselWinnerIndex).toBeLessThan(app.carouselItems.length - 1);
    expect(app.rouletteSpinning).toBe(true);
    expect(fixture.nativeElement.querySelector('.spin-overlay')).toBeTruthy();
    expect(scrollToResult).not.toHaveBeenCalled();
    (app as any).finishCarousel();
    expect(app.showDrawResult).toBe(true);
    expect(app.result?.title).toBe('A new video');
    expect(
      fixture.debugElement.query(By.directive(DrawPage)).componentInstance.vm.showDrawResult,
    ).toBe(true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('A new video');
    expect(fixture.nativeElement.querySelector('.spin-overlay')).toBeNull();
    expect(fixture.nativeElement.querySelector('.spinner')).toBeNull();
    if (scrollBehavior) {
      expect(scrollToResult).toHaveBeenCalledExactlyOnceWith({
        block: 'start',
        behavior: scrollBehavior,
      });
    } else {
      expect(scrollToResult).not.toHaveBeenCalled();
    }
  });

  it('can draw when the only eligible video is already watched', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    app.stats = { ...app.stats, drawable: 0, drawableIncludingWatched: 1 };
    app.go('draw');
    await fixture.whenStable();

    const labels = Array.from(
      fixture.nativeElement.querySelectorAll('label'),
    ) as HTMLLabelElement[];
    const option = labels
      .find((label) => label.textContent?.includes('Inclure les vidéos déjà'))
      ?.querySelector('input');
    const button: HTMLButtonElement = fixture.nativeElement.querySelector('.draw-button');
    expect(option?.checked).toBe(false);
    expect(button.disabled).toBe(true);

    option!.click();
    await fixture.whenStable();
    expect(button.disabled).toBe(false);
    expect(fixture.nativeElement.querySelector('.draw-available').textContent.trim()).toBe(
      '1 vidéo disponible',
    );
    button.click();
    const candidates = http.expectOne(
      (request) =>
        request.url.startsWith('/api/videos') &&
        new URLSearchParams(request.url.split('?')[1]).get('status') === 'unwatched-or-watched',
    );
    const watched = {
      id: 'video-1',
      title: 'Une vidéo déjà vue',
      thumbnail: '',
      publishedAt: '2026-01-01T00:00:00Z',
      durationSeconds: 100,
      status: 'watched',
      channelIds: [],
    };
    candidates.flush([watched]);
    await Promise.resolve();
    const request = http.expectOne({ method: 'POST', url: '/api/draw' });
    expect(request.request.body.includeWatched).toBe(true);
    request.flush(watched);
    await Promise.resolve();
    http.expectOne('/api/draws').flush([]);
    http.expectOne('/api/stats').flush(app.stats);
    await fixture.whenStable();
    expect(app.result?.status).toBe('watched');
  });

  it('opens the dedicated player page and returns to the previous page', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    await app.openPlayer({ id: 'abcdefghijk', title: 'Embedded video' });
    await fixture.whenStable();

    const iframe = fixture.nativeElement.querySelector('iframe') as HTMLIFrameElement;
    expect(iframe).toBeTruthy();
    expect(iframe.src).toContain('youtube-nocookie.com/embed/abcdefghijk');
    expect(fixture.nativeElement.querySelector('.watch-page')?.textContent).toContain(
      'Embedded video',
    );
    expect(fixture.nativeElement.querySelector('.player-backdrop')).toBeNull();

    app.closePlayer();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.watch-page')).toBeNull();
    expect(app.page).toBe('dashboard');
  });

  it('restores the player when its route is opened directly', async () => {
    const { fixture, app } = await fixtureWithLoadedData();

    await TestBed.inject(Router).navigateByUrl('/player/abcdefghijk?from=videos');
    const videoRequest = http.expectOne('/api/videos/abcdefghijk');
    videoRequest.flush({
      id: 'abcdefghijk',
      title: 'Reloaded video',
      rating: 7,
      thumbnail: '',
      publishedAt: '2026-01-01T00:00:00Z',
      durationSeconds: 120,
      status: 'unwatched',
      channelIds: [],
    });
    await fixture.whenStable();

    expect(app.page).toBe('player');
    expect(app.previousPage).toBe('videos');
    expect(fixture.nativeElement.querySelector('.watch-page')?.textContent).toContain(
      'Reloaded video',
    );
    expect(fixture.nativeElement.querySelector('iframe')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.stars input:checked').value).toBe('7');
    expect(fixture.nativeElement.querySelectorAll('.stars .full')).toHaveLength(3);
    expect(fixture.nativeElement.querySelectorAll('.stars .half')).toHaveLength(1);
  });

  it('distinguishes a zero rating from an unrated video in the player and catalog', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    const video = {
      id: 'abcdefghijk',
      title: 'Test',
      publishedAt: '2026-01-01',
      durationSeconds: 30,
      status: 'unwatched',
      rating: null,
      communityRating: { average: null, count: 0 },
    };
    const element = fixture.nativeElement as HTMLElement;
    await TestBed.inject(Router).navigateByUrl('/videos');
    http.expectOne(api + '/videos?offset=0').flush([video]);
    await fixture.whenStable();
    expect(element.querySelector('.video-rating')).toBeNull();
    const community = () => element.querySelector('app-community-rating')?.textContent;
    expect(community()).toContain('Aucun vote');
    await app.openPlayer(app.videos[0]);
    await fixture.whenStable();
    expect(element.querySelector('.rating-heading')?.textContent).toContain('Non notée');
    expect(element.querySelector('app-rating-badge')).toBeNull();
    element.querySelector<HTMLButtonElement>('.rating-labels button')!.click();
    const save = http.expectOne({ method: 'PATCH', url: api + '/videos/abcdefghijk/rating' });
    expect(save.request.body).toEqual({ rating: 0 });
    save.flush({ rating: 0, communityRating: { average: 0, count: 1 } });
    await fixture.whenStable();
    expect(community()).toContain('0/10');
    expect(community()).toContain('1 vote');
    expect(element.querySelector('.rating-heading')?.textContent).toContain('0/10');
    expect(element.querySelector('.rating-value span')?.textContent).toBe('Flop');
    expect(element.querySelector('app-rating-badge')?.getAttribute('data-tier')).toBe('Flop');
    expect(element.querySelector('app-rating-badge.rain')).toBeTruthy();
    expect(app.activeVideo?.status).toBe('unwatched');
    app.closePlayer();
    await expect.poll(() => app.page).toBe('videos');
    http.expectOne(api + '/videos?offset=0').flush([
      { ...video, rating: 0, communityRating: { average: 4.5, count: 2 } },
      { ...video, id: 'abcdefghijl', rating: 10 },
    ]);
    await expect
      .poll(() => element.querySelector('.video-rating')?.textContent)
      .toContain('0/10 · Flop');
    expect(community()).toContain('4,5/10');
    expect(community()).toContain('2 votes');
    expect(element.querySelector('.video-rating[data-tier="Flop"]')).toBeTruthy();
    expect(element.querySelector('.video-rating[data-tier="Masterclass"] i')).toBeTruthy();
    await app.openPlayer(app.videos[0]);
    await fixture.whenStable();
    element.querySelector<HTMLButtonElement>('.rating-heading button')!.click();
    const clear = http.expectOne(api + '/videos/abcdefghijk/rating');
    expect(clear.request.body).toEqual({ rating: null });
    clear.flush({ rating: null, communityRating: { average: 9, count: 1 } });
    await fixture.whenStable();
    expect(community()).toContain('9/10');
    expect(app.videos[0].communityRating).toEqual({ average: 9, count: 1 });
    expect(element.querySelector('.rating-heading')?.textContent).toContain('Non notée');
  });

  it('previews each half-star without saving until clicked and cancels on pointer exit', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    await app.openPlayer({ id: 'abcdefghijk', title: 'Test', rating: 4 });
    await fixture.whenStable();
    const stars = fixture.nativeElement.querySelector('.stars') as HTMLElement;
    const options = stars.querySelectorAll('input');
    expect(options).toHaveLength(10);
    expect(fixture.nativeElement.querySelector('input[type=range]')).toBeNull();
    const score = () => fixture.nativeElement.querySelector('.rating-heading strong').textContent;
    const label = () => fixture.nativeElement.querySelector('.rating-value span').textContent;
    const tooltip = () => stars.querySelector('[role=tooltip]');
    const labels = [
      'Flop',
      'Flop',
      'Bof',
      'Bof',
      'Meh',
      'Bon',
      'Bon',
      'Cool',
      'Cool',
      'Masterclass',
    ];
    expect(tooltip()).toBeNull();
    for (const [index, option] of options.entries()) {
      option.dispatchEvent(new Event('pointerenter'));
      fixture.detectChanges();
      expect(score()).toBe(index + 1 + '/10');
      expect(label()).toBe(labels[index]);
      const badge = fixture.nativeElement.querySelector('app-rating-badge');
      expect(badge.getAttribute('data-tier')).toBe(labels[index]);
      expect(badge.classList.contains('rain')).toBe(false);
      expect(!!badge.querySelector('i')).toBe(index === 9);
      expect(tooltip()?.textContent).toBe(score() + ' · ' + labels[index]);
      expect(option.getAttribute('aria-label')).toBe(index + 1 + ' sur 10, ' + labels[index]);
      expect(stars.querySelectorAll('.full')).toHaveLength(Math.floor((index + 1) / 2));
      expect(stars.querySelectorAll('.half')).toHaveLength((index + 1) % 2);
      expect(options[3].checked).toBe(true);
    }
    stars.dispatchEvent(new Event('pointerleave'));
    fixture.detectChanges();
    expect(score()).toBe('4/10');
    expect(label()).toBe('Bof');
    expect(fixture.nativeElement.querySelector('app-rating-badge i')).toBeNull();
    expect(tooltip()).toBeNull();
    http.expectNone(api + '/videos/abcdefghijk/rating');
    options[6].dispatchEvent(new Event('pointerenter'));
    options[6].click();
    stars.dispatchEvent(new Event('pointerleave'));
    const save = http.expectOne(api + '/videos/abcdefghijk/rating');
    expect(save.request.body).toEqual({ rating: 7 });
    save.flush({ rating: 7 });
    await fixture.whenStable();
    expect(score()).toBe('7/10');
    expect(label()).toBe('Bon');
    expect(options[6].checked).toBe(true);
  });

  it('saves star clicks in order and restores the last saved value on error', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    await app.openPlayer({ id: 'abcdefghijk', title: 'Test', rating: 6 });
    await fixture.whenStable();
    const url = api + '/videos/abcdefghijk/rating';
    const options = fixture.nativeElement.querySelectorAll('.stars input');
    options[6].click();
    const first = http.expectOne(url);
    expect(first.request.body).toEqual({ rating: 7 });
    for (const index of [7, 8, 9]) options[index].click();
    http.expectNone(url);
    first.flush({ rating: 7 });
    await Promise.resolve();
    const last = http.expectOne(url);
    expect(last.request.body).toEqual({ rating: 10 });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.rating-heading').textContent).toContain('10/10');
    last.flush({}, { status: 500, statusText: 'Error' });
    await expect.poll(() => options[6].checked).toBe(true);
    expect(app.activeVideo?.rating).toBe(7);
    expect(fixture.nativeElement.textContent).toContain('Impossible d’enregistrer la note.');
  });

  it('marks a video watched only when playback starts and respects undo on resume', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    const video = { id: 'abcdefghijk', title: 'Test', status: 'unwatched' } as const;
    app.draws = [{ videoId: video.id, status: video.status }];
    await app.openPlayer(video);
    await fixture.whenStable();
    const url = api + '/videos/abcdefghijk/status';
    for (const state of [-1, 5, 3, 2]) changePlayerState(state);
    http.expectNone(url);

    changePlayerState(1);
    changePlayerState(1);
    const update = http.expectOne({ method: 'PATCH', url });
    expect(update.request.body).toEqual({ status: 'watched' });
    update.flush({ ok: true });
    await Promise.resolve();
    http.expectOne(api + '/stats').flush({ total: 3, unwatched: 1, watched: 2 });
    await fixture.whenStable();
    expect(app.activeVideo?.status).toBe('watched');
    expect(app.draws[0].status).toBe('watched');
    expect(app.watched).toBe(2);

    fixture.nativeElement.querySelector('.watch-page .status-action').click();
    const undo = http.expectOne({ method: 'PATCH', url });
    expect(undo.request.body).toEqual({ status: 'unwatched' });
    undo.flush({ ok: true });
    await Promise.resolve();
    http.expectOne(api + '/stats').flush({ total: 3, unwatched: 2, watched: 1 });
    await fixture.whenStable();
    changePlayerState(2);
    changePlayerState(1);
    http.expectNone(url);
    expect(app.activeVideo?.status).toBe('unwatched');
    expect(app.draws[0].status).toBe('unwatched');
  });

  it('ignores playback events from a previous player for the same video', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    const video = { id: 'abcdefghijk', title: 'Test' };
    await app.openPlayer(video);
    await fixture.whenStable();
    const previousStateChange = changePlayerState;
    app.closePlayer();
    await fixture.whenStable();
    await app.openPlayer(video);
    await fixture.whenStable();
    previousStateChange(1);
    http.expectNone(api + '/videos/abcdefghijk/status');
  });

  it('marks a video watched when the API connects after playback has started', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    await app.openPlayer({ id: 'abcdefghijk', title: 'Test', status: 'unwatched' });
    await fixture.whenStable();
    reportPlayerReady(1);
    const request = http.expectOne({ method: 'PATCH', url: api + '/videos/abcdefghijk/status' });
    expect(request.request.body).toEqual({ status: 'watched' });
    request.flush({ ok: true });
    await Promise.resolve();
    http.expectOne(api + '/stats').flush(app.stats);
    await fixture.whenStable();
    expect(app.activeVideo?.status).toBe('watched');
  });

  it('lets the user undo the watched status', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    await app.openPlayer({ id: 'abcdefghijk', title: 'Already watched', status: 'watched' });
    await fixture.whenStable();
    changePlayerState(1);
    http.expectNone(api + '/videos/abcdefghijk/status');
    app.toggleWatched(app.activeVideo!);

    const update = http.expectOne({
      method: 'PATCH',
      url: '/api/videos/abcdefghijk/status',
    });
    expect(update.request.body).toEqual({ status: 'unwatched' });
    update.flush({ ok: true });
    await Promise.resolve();
    http
      .expectOne('/api/stats')
      .flush({ total: 1, unwatched: 1, watched: 0, ignored: 0, draws: 0 });
    await fixture.whenStable();

    expect(app.activeVideo?.status).toBe('unwatched');
    expect(fixture.nativeElement.textContent).toContain('Marquer comme vue');
  });

  it('offers a YouTube link when the embedded player reports a restriction', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    await app.openPlayer({ id: 'abcdefghijk', title: 'Blocked embed' });
    await fixture.whenStable();

    reportPlayerError(101);
    await fixture.whenStable();
    expect(
      fixture.nativeElement.querySelector('.player-support [role="alert"]').textContent,
    ).toContain('interdit');
    expect(fixture.nativeElement.querySelector('.player-support a').href).toBe(
      'https://www.youtube.com/watch?v=abcdefghijk',
    );

    app.closePlayer();
  });

  it('renders the iframe and the YouTube link before the YouTube API responds', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    window.YT = undefined;
    const previousCallback = window.onYouTubeIframeAPIReady;
    try {
      await app.openPlayer({ id: 'abcdefghijk', title: 'Embedded video' });
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('.watch-frame iframe')).toBeTruthy();
      expect(fixture.nativeElement.querySelector('.player-support a').href).toBe(
        'https://www.youtube.com/watch?v=abcdefghijk',
      );
    } finally {
      const script = document.querySelector('script[src="https://www.youtube.com/iframe_api"]');
      script?.dispatchEvent(new Event('error'));
      script?.remove();
      window.onYouTubeIframeAPIReady = previousCallback;
    }
  });

  it('keeps dashboard counters global while catalog filters change', async () => {
    const { fixture, app } = await fixtureWithLoadedData();
    app.selectedChannel = 'channel-filtered';
    app.filterStatus = 'watched';
    const filtering = app.filtersChanged();
    const request = http.expectOne((request) => request.url.startsWith('/api/videos'));
    expect(request.request.url).toContain('channelId=channel-filtered');
    expect(request.request.url).toContain('status=watched');
    request.flush([
      { id: 'one-watched-video', title: 'Filtered video', status: 'watched', channelIds: [] },
    ]);
    await filtering;

    expect(app.videos).toHaveLength(1);
    expect(app.total).toBe(3);
    expect(app.unwatched).toBe(2);
    expect(app.watched).toBe(1);
    expect(app.stats.draws).toBe(4);
  });
});
