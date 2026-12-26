import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { By } from '@angular/platform-browser';
import { App } from './app';
import { routes } from './app.routes';
import { provideRouter } from '@angular/router';
import { DrawPage } from './draw-page';

describe('App', () => {
  let http: HttpTestingController;
  let originalYoutubeApi: Window['YT'];
  let latestPlayerOptions: any;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter(routes)],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    originalYoutubeApi = window.YT;
    latestPlayerOptions = undefined;
    window.YT = {
      Player: class {
        constructor(_element: HTMLElement, options: any) {
          latestPlayerOptions = options;
          queueMicrotask(() => options.events.onReady({ target: this }));
        }
        destroy() {}
      },
    };
  });

  afterEach(() => {
    http.verify();
    window.YT = originalYoutubeApi;
  });

  async function fixtureWithLoadedData() {
    const fixture = TestBed.createComponent(App);
    fixture.autoDetectChanges();
    await TestBed.inject(Router).navigateByUrl('/dashboard');
    http.expectOne('http://localhost:3000/api/channels').flush([]);
    http
      .expectOne((request) => request.url.startsWith('http://localhost:3000/api/videos'))
      .flush([]);
    http.expectOne('http://localhost:3000/api/draws').flush([]);
    http
      .expectOne('http://localhost:3000/api/stats')
      .flush({ total: 3, unwatched: 2, watched: 1, ignored: 0, draws: 4 });
    await fixture.whenStable();
    return fixture;
  }

  it('renders the dashboard after its initial requests finish', async () => {
    const fixture = await fixtureWithLoadedData();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('h1')?.textContent).toContain('Bonjour');
    expect(fixture.nativeElement.querySelector('.initial-loader')).toBeNull();
  });

  it('shows a newly added channel without a page refresh', async () => {
    const fixture = await fixtureWithLoadedData();
    await fixture.whenStable();
    const app = fixture.componentInstance;
    app.go('channels');
    app.channelInput = 'https://youtube.com/@example';
    const adding = app.addChannel();

    http.expectOne({ method: 'POST', url: 'http://localhost:3000/api/channels' }).flush({});
    await Promise.resolve();
    http.expectOne('http://localhost:3000/api/channels').flush([
      {
        id: 'UCexample',
        title: 'Example Channel',
        thumbnail: '',
        video_count: 1,
        synced_at: null,
      },
    ]);
    http
      .expectOne((request) => request.url.startsWith('http://localhost:3000/api/videos'))
      .flush([]);
    http.expectOne('http://localhost:3000/api/draws').flush([]);
    http
      .expectOne('http://localhost:3000/api/stats')
      .flush({ total: 1, unwatched: 1, watched: 0, ignored: 0, draws: 0 });
    await adding;
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Example Channel');
    expect(TestBed.inject(Router).url).toBe('/channels');
  });

  it('renders the selected video as soon as the draw request finishes', async () => {
    const fixture = await fixtureWithLoadedData();
    const app = fixture.componentInstance;
    app.go('draw');
    await fixture.whenStable();
    expect(fixture.debugElement.query(By.directive(DrawPage))?.componentInstance.vm).toBe(app);
    const drawing = app.draw();
    const candidates = http.expectOne(
      (request) =>
        request.url.startsWith('http://localhost:3000/api/videos') &&
        request.url.includes('status=unwatched'),
    );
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
    http.expectOne({ method: 'POST', url: 'http://localhost:3000/api/draw' }).flush({
      id: 'video-1',
      title: 'A new video',
      thumbnail: '',
      publishedAt: '2026-01-01T00:00:00Z',
      durationSeconds: 60,
      status: 'unwatched',
      channelIds: [],
    });
    await Promise.resolve();
    http.expectOne('http://localhost:3000/api/draws').flush([]);
    http
      .expectOne('http://localhost:3000/api/stats')
      .flush({ total: 1, unwatched: 1, watched: 0, ignored: 0, draws: 1 });
    await drawing;
    await fixture.whenStable();

    expect(app.carouselItems[app.carouselWinnerIndex]?.video.title).toBe('A new video');
    expect(app.carouselWinnerIndex).toBeGreaterThan(0);
    expect(app.carouselWinnerIndex).toBeLessThan(app.carouselItems.length - 1);
    expect(app.rouletteSpinning).toBe(true);
    expect(fixture.nativeElement.querySelector('.spin-overlay')).toBeTruthy();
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
  });

  it('opens the dedicated player page and returns to the previous page', async () => {
    const fixture = await fixtureWithLoadedData();
    const app = fixture.componentInstance;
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
    const fixture = await fixtureWithLoadedData();
    const app = fixture.componentInstance;

    await TestBed.inject(Router).navigateByUrl('/player/abcdefghijk?from=videos');
    const videoRequest = http.expectOne('http://localhost:3000/api/videos/abcdefghijk');
    videoRequest.flush({
      id: 'abcdefghijk',
      title: 'Reloaded video',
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
  });

  it('lets the user undo the watched status', async () => {
    const fixture = await fixtureWithLoadedData();
    const app = fixture.componentInstance;
    await app.openPlayer({ id: 'abcdefghijk', title: 'Already watched', status: 'watched' });
    app.toggleWatched(app.activeVideo!);

    const update = http.expectOne({
      method: 'PATCH',
      url: 'http://localhost:3000/api/videos/abcdefghijk/status',
    });
    expect(update.request.body).toEqual({ status: 'unwatched' });
    update.flush({ ok: true });
    await Promise.resolve();
    http
      .expectOne('http://localhost:3000/api/stats')
      .flush({ total: 1, unwatched: 1, watched: 0, ignored: 0, draws: 0 });
    await fixture.whenStable();

    expect(app.activeVideo?.status).toBe('unwatched');
    expect(fixture.nativeElement.textContent).toContain('Marquer comme vue');
  });

  it('redirects to YouTube when the embedded player reports a restriction', async () => {
    const fixture = await fixtureWithLoadedData();
    const app = fixture.componentInstance;
    await app.openPlayer({ id: 'abcdefghijk', title: 'Blocked embed' });
    await fixture.whenStable();

    latestPlayerOptions.events.onError({ data: 101, target: { destroy() {} } });
    await fixture.whenStable();
    expect(app.playerErrorMessage).toContain('interdit');
    expect(app.fallbackUrl).toBe('https://www.youtube.com/watch?v=abcdefghijk');

    app.closePlayer();
  });

  it('keeps dashboard counters global while catalog filters change', async () => {
    const fixture = await fixtureWithLoadedData();
    const app = fixture.componentInstance;
    app.selectedChannel = 'channel-filtered';
    app.filterStatus = 'watched';
    const filtering = app.filtersChanged();
    const request = http.expectOne((request) =>
      request.url.startsWith('http://localhost:3000/api/videos'),
    );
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
