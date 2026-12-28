import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  Injector,
  OnInit,
  OnDestroy,
  ViewChild,
  ViewEncapsulation,
  afterNextRender,
  inject,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { api, Session } from './auth/session';
import { Subscriptions } from './channels/subscriptions';
import { Brand } from './brand';
import { Confirmation, ConfirmationDialog } from './confirmation';
import type { RatingSummary } from './community-rating';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { filter } from 'rxjs/operators';
import { darkThemeStorageKey, readDarkTheme } from './theme';

type Status = 'unwatched' | 'watched' | 'ignored';
type Video = {
  id: string;
  title: string;
  thumbnail: string;
  publishedAt: string;
  durationSeconds: number;
  status: Status;
  rating: number | null;
  communityRating: RatingSummary;
  channelIds: string[];
  description?: string;
};
type Channel = {
  drawEnabled: boolean;
  subscribed: boolean;
  id: string;
  title: string;
  thumbnail: string;
  video_count: number;
  synced_at: string | null;
};
type DashboardStats = {
  total: number;
  unwatched: number;
  drawable: number;
  drawableIncludingWatched: number;
  watched: number;
  ignored: number;
  draws: number;
};
type ReelSlot = { key: number; video: Video };
type Page =
  | 'dashboard'
  | 'channels'
  | 'draw'
  | 'videos'
  | 'history'
  | 'player'
  | 'profile'
  | 'clash'
  | 'member';
type PlayableVideo = {
  id: string;
  title: string;
  thumbnail?: string;
  publishedAt?: string;
  durationSeconds?: number;
  status?: Status;
  rating?: number | null;
  communityRating?: RatingSummary;
};
type YouTubePlayerEvent = { data: number; target: YouTubePlayer };
type YouTubePlayer = { destroy(): void; getPlayerState(): number };
type YouTubeApi = {
  PlayerState: { PLAYING: number };
  Player: new (
    element: HTMLElement,
    options: {
      events: {
        onReady: (event: { target: YouTubePlayer }) => void;
        onStateChange: (event: YouTubePlayerEvent) => void;
        onError: (event: YouTubePlayerEvent) => void;
      };
    },
  ) => YouTubePlayer;
};

declare global {
  interface Window {
    YT?: YouTubeApi;
    onYouTubeIframeAPIReady?: () => void;
  }
}

@Component({
  selector: 'app-workspace',
  standalone: true,
  imports: [Brand, ConfirmationDialog, NgTemplateOutlet, RouterOutlet, Subscriptions],
  providers: [Confirmation],
  templateUrl: './app.html',
  styleUrls: ['./player.scss', './responsive.scss'],
  encapsulation: ViewEncapsulation.None,
})
export class App implements OnInit, OnDestroy {
  readonly routerOutletData = this;
  @ViewChild('menu') private menu?: ElementRef<HTMLDialogElement>;

  private readonly http = inject(HttpClient);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly router = inject(Router);
  private readonly base = api;
  private readonly destroyRef = inject(DestroyRef);
  readonly session = inject(Session);
  readonly confirmation = inject(Confirmation);

  page: Page = 'dashboard';
  channels: Channel[] = [];
  videos: Video[] = [];
  stats: DashboardStats = {
    total: 0,
    drawable: 0,
    drawableIncludingWatched: 0,
    unwatched: 0,
    watched: 0,
    ignored: 0,
    draws: 0,
  };
  draws: any[] = [];
  result: Video | null = null;
  activeVideo: PlayableVideo | null = null;
  playerUrl: SafeResourceUrl | null = null;
  playerErrorMessage = '';
  previousPage: Exclude<Page, 'player'> = 'dashboard';
  private previousScrollY = 0;
  private youtubePlayer: YouTubePlayer | null = null;
  private youtubeApiPromise: Promise<YouTubeApi> | null = null;
  private carouselTimer: number | null = null;
  private carouselStartTimer: number | null = null;
  private reelViewport: HTMLElement | null = null;
  private reelTrack: HTMLElement | null = null;
  private spinAudioContext: AudioContext | null = null;
  error = '';
  notice = '';
  dark = readDarkTheme();

  initialLoading = true;
  refreshing = false;
  channelSaving = false;
  drawBusy = false;
  rouletteSpinning = false;
  showDrawResult = false;
  soundEnabled = true;
  carouselItems: ReelSlot[] = [];
  carouselWinnerIndex = 0;
  carouselOffset = 0;
  carouselTransition = false;
  videosLoading = false;
  moreVideos = false;
  private videoRequest = 0;
  historyLoading = false;
  syncingChannels = new Set<string>();
  savingStatuses = new Set<string>();
  readonly pendingRatings = new Map<string, number | null>();

  channelInput = '';
  selectedChannel = '';
  drawChannel = '';
  includeWatched = false;
  savingChannels = new Set<string>();
  get drawChannels() {
    return this.channels.filter((channel) => channel.drawEnabled);
  }
  get drawableCount(): number {
    return this.includeWatched ? this.stats.drawableIncludingWatched : this.stats.drawable;
  }
  filterStatus = 'all';
  search = '';
  excludeShorts = false;
  minDuration: number | null = null;
  maxDuration: number | null = null;
  selected = new Set<string>();

  @ViewChild('rouletteViewport')
  set rouletteViewportRef(ref: ElementRef<HTMLElement> | undefined) {
    this.reelViewport = ref?.nativeElement ?? null;
  }

  @ViewChild('rouletteTrack')
  set rouletteTrackRef(ref: ElementRef<HTMLElement> | undefined) {
    this.reelTrack = ref?.nativeElement ?? null;
  }

  ngOnInit(): void {
    this.syncPageWithUrl(this.router.url);
    void this.loadAll();
    this.router.events
      .pipe(takeUntilDestroyed(this.destroyRef))
      .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
      .subscribe((event) => this.syncPageWithUrl(event.urlAfterRedirects));
  }

  ngOnDestroy(): void {
    this.clearPlayerState();
    if (this.carouselStartTimer !== null) window.clearTimeout(this.carouselStartTimer);
    if (this.carouselTimer !== null) window.clearTimeout(this.carouselTimer);
    void this.spinAudioContext?.close();
  }

  private syncPageWithUrl(url: string): void {
    this.confirmation.answer(false);
    this.closeMenu();
    const previous = this.page;
    const path = url.split('?')[0];
    if (path.startsWith('/player/')) this.page = 'player';
    else if (path === '/channels') this.page = 'channels';
    else if (path === '/draw') this.page = 'draw';
    else if (path === '/clash') this.page = 'clash';
    else if (path.startsWith('/profile/')) this.page = 'member';
    else if (path === '/videos') this.page = 'videos';
    else if (path === '/history') this.page = 'history';
    else if (path === '/profile') this.page = 'profile';
    else this.page = 'dashboard';
    if (previous !== 'videos' && this.page === 'videos' && !this.initialLoading)
      void this.filtersChanged();
    this.updateView();
  }

  private updateView(): void {
    this.cdr.markForCheck();
  }

  async loadAll(): Promise<void> {
    if (this.initialLoading) this.updateView();
    else this.refreshing = true;
    this.error = '';
    this.updateView();
    try {
      await Promise.all([
        this.loadChannels(),
        this.page === 'videos' ? this.loadVideos() : undefined,
        this.loadDraws(),
        this.loadStats(),
      ]);
    } catch (e: any) {
      this.error = e.error?.error ?? 'Impossible de joindre l’API locale.';
    } finally {
      this.initialLoading = false;
      this.refreshing = false;
      this.updateView();
    }
  }

  async subscriptionsChanged(finished: boolean) {
    try {
      await Promise.all([this.loadChannels(), this.loadStats()]);
      if (finished && this.page === 'videos') await this.filtersChanged();
    } catch {
      this.error = 'Impossible d’actualiser la bibliothèque.';
      this.updateView();
    }
  }

  async toggleDraw(channel: Channel) {
    if (this.savingChannels.has(channel.id)) return;
    this.savingChannels.add(channel.id);
    try {
      await firstValueFrom(
        this.http.patch(this.base + '/channels/' + channel.id, {
          drawEnabled: !channel.drawEnabled,
        }),
      );
      await Promise.all([this.loadChannels(), this.loadStats()]);
    } catch {
      this.error = 'Impossible de modifier la sélection de tirage.';
    } finally {
      this.savingChannels.delete(channel.id);
      this.updateView();
    }
  }

  async loadChannels(): Promise<void> {
    this.channels = await firstValueFrom(this.http.get<Channel[]>(`${this.base}/channels`));
    if (!this.drawChannels.some((c) => c.id === this.drawChannel)) this.drawChannel = '';
    if (!this.channels.some((c) => c.id === this.selectedChannel)) this.selectedChannel = '';
    this.updateView();
  }

  async loadVideos(append = false): Promise<void> {
    const current = ++this.videoRequest;
    const p = new URLSearchParams({ offset: String(append ? this.videos.length : 0) });
    if (this.selectedChannel) p.set('channelId', this.selectedChannel);
    if (this.filterStatus !== 'all') p.set('status', this.filterStatus);
    if (this.excludeShorts) p.set('excludeShorts', 'true');
    if (this.minDuration != null) p.set('minDuration', String(this.minDuration * 60));
    if (this.maxDuration != null) p.set('maxDuration', String(this.maxDuration * 60));
    if (this.search) p.set('q', this.search);

    this.videosLoading = true;
    this.updateView();
    try {
      const page = await firstValueFrom(this.http.get<Video[]>(`${this.base}/videos?${p}`));
      if (current !== this.videoRequest) return;
      this.moreVideos = page.length > 60;
      const videos = page.slice(0, 60);
      this.videos = append
        ? [...new Map([...this.videos, ...videos].map((video) => [video.id, video])).values()]
        : videos;
    } finally {
      if (current === this.videoRequest) this.videosLoading = false;
      this.updateView();
    }
  }

  async loadDraws(): Promise<void> {
    this.historyLoading = true;
    this.updateView();
    try {
      this.draws = await firstValueFrom(this.http.get<any[]>(`${this.base}/draws`));
    } finally {
      this.historyLoading = false;
      this.updateView();
    }
  }

  async loadStats(): Promise<void> {
    this.stats = await firstValueFrom(this.http.get<DashboardStats>(`${this.base}/stats`));
    this.updateView();
  }

  async addChannel(): Promise<void> {
    if (!this.channelInput.trim() || this.channelSaving) return;
    this.error = '';
    this.channelSaving = true;
    this.updateView();
    try {
      await firstValueFrom(this.http.post(`${this.base}/channels`, { input: this.channelInput }));
      this.channelInput = '';
      this.updateView();
      await this.loadAll();
      this.flash('Chaîne ajoutée et synchronisée.');
    } catch (e: any) {
      this.error = e.error?.error ?? 'Échec de l’ajout de la chaîne.';
    } finally {
      this.channelSaving = false;
      this.updateView();
    }
  }

  async sync(channel: Channel): Promise<void> {
    if (this.syncingChannels.has(channel.id)) return;
    this.syncingChannels.add(channel.id);
    this.updateView();
    try {
      await firstValueFrom(this.http.post(`${this.base}/channels/${channel.id}/sync`, {}));
      await this.loadAll();
      this.flash('Synchronisation terminée.');
    } catch (e: any) {
      this.error = e.error?.error ?? 'Échec de la synchronisation.';
    } finally {
      this.syncingChannels.delete(channel.id);
      this.updateView();
    }
  }

  async remove(channel: Channel): Promise<void> {
    const accepted = await this.confirmation.ask({
      title: 'Retirer cette chaîne ?',
      message: `« ${channel.title} » sera retirée de votre bibliothèque. Votre historique et vos notes seront conservés.`,
      action: 'Retirer la chaîne',
    });
    if (!accepted) return;
    try {
      await firstValueFrom(this.http.delete(`${this.base}/channels/${channel.id}`));
      if (this.selectedChannel === channel.id) this.selectedChannel = '';
      this.selected.clear();
      await this.loadAll();
    } catch (e: any) {
      this.error = e.error?.error ?? 'Échec de la suppression de la chaîne.';
      this.updateView();
    }
  }

  async draw(): Promise<void> {
    if (this.drawBusy || this.rouletteSpinning) return;
    this.drawBusy = true;
    this.error = '';
    this.result = null;
    this.showDrawResult = false;
    this.carouselItems = [];
    this.carouselOffset = 0;
    this.carouselTransition = false;
    this.prepareSpinAudio();
    this.updateView();
    try {
      const options = {
        channelId: this.drawChannel || undefined,
        includeWatched: this.includeWatched,
        excludeShorts: this.excludeShorts,
        minDuration: (this.minDuration ?? 0) * 60,
        maxDuration: (this.maxDuration ?? 1440) * 60,
      };
      const filters = new URLSearchParams({
        status: options.includeWatched ? 'unwatched-or-watched' : 'unwatched',
        drawOnly: 'true',
        minDuration: String(options.minDuration),
        maxDuration: String(options.maxDuration),
      });
      if (options.channelId) filters.set('channelId', options.channelId);
      if (options.excludeShorts) filters.set('excludeShorts', 'true');
      const candidates = await firstValueFrom(
        this.http.get<Video[]>(`${this.base}/videos?${filters}`),
      );
      if (!candidates.length) {
        this.error = 'Aucune vidéo disponible avec ces filtres.';
        return;
      }
      this.result = await firstValueFrom(this.http.post<Video>(`${this.base}/draw`, options));
      this.startCarousel(candidates, this.result);
      this.updateView();
      await Promise.all([this.loadDraws(), this.loadStats()]);
    } catch (e: any) {
      this.error = e.error?.error ?? 'Aucune vidéo disponible.';
      this.result = null;
    } finally {
      this.drawBusy = false;
      this.updateView();
      this.scrollToDrawResult();
    }
  }

  private startCarousel(candidates: Video[], winner: Video): void {
    const spinsBeforeWinner = 44;
    const spinsAfterWinner = 16;
    const otherCandidates = candidates.filter((video) => video.id !== winner.id);
    const decoyPool = [...(otherCandidates.length ? otherCandidates : candidates)];
    for (let index = decoyPool.length - 1; index > 0; index--) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      [decoyPool[index], decoyPool[swapIndex]] = [decoyPool[swapIndex], decoyPool[index]];
    }
    this.carouselWinnerIndex = spinsBeforeWinner;
    const decoys = Array.from({ length: spinsBeforeWinner + spinsAfterWinner }, (_, key) => ({
      key,
      video: decoyPool[key % decoyPool.length],
    }));
    this.carouselItems = [
      ...decoys.slice(0, spinsBeforeWinner),
      { key: spinsBeforeWinner, video: winner },
      ...decoys.slice(spinsBeforeWinner).map((slot) => ({ ...slot, key: slot.key + 1 })),
    ];
    this.carouselTransition = false;
    this.carouselOffset = 0;
    this.rouletteSpinning = true;
    this.updateView();

    this.carouselStartTimer = window.setTimeout(() => {
      this.carouselStartTimer = null;
      const viewport = this.reelViewport;
      const track = this.reelTrack;
      const firstTile = track?.querySelector<HTMLElement>('.reel-card');
      if (!viewport || !track || !firstTile) {
        this.finishCarousel();
        return;
      }
      const tileWidth = firstTile.getBoundingClientRect().width;
      const gap = Number.parseFloat(getComputedStyle(track).columnGap || '0') || 0;
      const step = tileWidth + gap;
      const centeredFirstTile = viewport.clientWidth / 2 - tileWidth / 2;
      this.carouselOffset = centeredFirstTile;
      this.updateView();
      window.requestAnimationFrame(() => {
        this.carouselTransition = true;
        this.carouselOffset = centeredFirstTile - step * this.carouselWinnerIndex;
        this.playSpinSound();
        this.updateView();
        this.carouselTimer = window.setTimeout(() => this.finishCarousel(), 5200);
      });
    }, 40);
  }

  private finishCarousel(): void {
    if (this.carouselStartTimer !== null) window.clearTimeout(this.carouselStartTimer);
    this.carouselStartTimer = null;
    if (this.carouselTimer !== null) window.clearTimeout(this.carouselTimer);
    this.carouselTimer = null;
    this.rouletteSpinning = false;
    this.showDrawResult = true;
    this.updateView();
    this.scrollToDrawResult();
  }

  private scrollToDrawResult(): void {
    if (this.page !== 'draw' || this.drawBusy || !this.showDrawResult || !this.result) return;
    const stackedLayout = window.matchMedia?.('(max-width: 740px)');
    if (!stackedLayout?.matches) return;

    afterNextRender(
      {
        write: () => {
          if (!stackedLayout.matches || this.page !== 'draw' || !this.showDrawResult) return;
          this.host.nativeElement.querySelector('.result-panel')?.scrollIntoView({
            block: 'start',
            behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
              ? 'instant'
              : 'smooth',
          });
        },
      },
      { injector: this.injector },
    );
  }

  private prepareSpinAudio(): void {
    if (!this.soundEnabled || this.spinAudioContext) return;
    const AudioContextConstructor = window.AudioContext;
    if (!AudioContextConstructor) return;
    try {
      this.spinAudioContext = new AudioContextConstructor();
      void this.spinAudioContext.resume().catch(() => undefined);
    } catch {
      this.spinAudioContext = null;
    }
  }

  private playSpinSound(): void {
    const context = this.spinAudioContext;
    if (!this.soundEnabled || !context) return;
    const start = context.currentTime + 0.02;
    const duration = 4.9;

    const noiseBuffer = context.createBuffer(
      1,
      Math.ceil(context.sampleRate * duration),
      context.sampleRate,
    );
    const noise = noiseBuffer.getChannelData(0);
    for (let i = 0; i < noise.length; i++) noise[i] = Math.random() * 2 - 1;
    const noiseSource = context.createBufferSource();
    const filter = context.createBiquadFilter();
    const whooshGain = context.createGain();
    noiseSource.buffer = noiseBuffer;
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(3000, start);
    filter.frequency.exponentialRampToValueAtTime(520, start + duration);
    filter.Q.setValueAtTime(0.65, start);
    whooshGain.gain.setValueAtTime(0.0001, start);
    whooshGain.gain.linearRampToValueAtTime(0.055, start + 0.35);
    whooshGain.gain.linearRampToValueAtTime(0.0001, start + duration);
    noiseSource.connect(filter).connect(whooshGain).connect(context.destination);
    noiseSource.start(start);
    noiseSource.stop(start + duration + 0.02);

    const tickCount = 34;
    for (let i = 0; i < tickCount; i++) {
      const progress = i / (tickCount - 1);
      const at = start + duration * (0.25 * progress + 0.75 * progress * progress);
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'triangle';
      oscillator.frequency.setValueAtTime(1250 - progress * 520, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.linearRampToValueAtTime(0.045 - progress * 0.014, at + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.045);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.05);
    }

    const hitAt = start + duration + 0.035;
    const thud = context.createOscillator();
    const thudGain = context.createGain();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(145, hitAt);
    thud.frequency.exponentialRampToValueAtTime(62, hitAt + 0.16);
    thudGain.gain.setValueAtTime(0.22, hitAt);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, hitAt + 0.22);
    thud.connect(thudGain).connect(context.destination);
    thud.start(hitAt);
    thud.stop(hitAt + 0.23);

    const chime = context.createOscillator();
    const chimeGain = context.createGain();
    chime.type = 'sine';
    chime.frequency.setValueAtTime(880, hitAt + 0.02);
    chimeGain.gain.setValueAtTime(0.0001, hitAt + 0.02);
    chimeGain.gain.linearRampToValueAtTime(0.045, hitAt + 0.035);
    chimeGain.gain.exponentialRampToValueAtTime(0.0001, hitAt + 0.34);
    chime.connect(chimeGain).connect(context.destination);
    chime.start(hitAt + 0.02);
    chime.stop(hitAt + 0.35);
  }

  async setRating(video: PlayableVideo, rating: number | null): Promise<void> {
    const { id } = video;
    const saving = this.pendingRatings.has(id);
    if (!saving && (video.rating ?? null) === rating) return;
    this.pendingRatings.set(id, rating);
    this.updateView();
    // Keep rapid keyboard changes in order, sending only the latest pending value.
    if (saving) return;
    try {
      do {
        rating = this.pendingRatings.get(id) ?? null;
        const saved = await firstValueFrom(
          this.http.patch<Pick<Video, 'rating' | 'communityRating'>>(
            `${this.base}/videos/${id}/rating`,
            { rating },
          ),
        );
        Object.assign(video, saved);
        if (this.activeVideo?.id === id) Object.assign(this.activeVideo, saved);
        if (this.result?.id === id) Object.assign(this.result, saved);
        for (const item of this.videos) if (item.id === id) Object.assign(item, saved);
        for (const draw of this.draws) if (draw.videoId === id) Object.assign(draw, saved);
      } while (!this.destroyRef.destroyed && this.pendingRatings.get(id) !== rating);
    } catch (e: any) {
      this.error = e.error?.error ?? 'Impossible d’enregistrer la note.';
    } finally {
      this.pendingRatings.delete(id);
      this.updateView();
    }
  }

  async setStatus(video: PlayableVideo, status: Status): Promise<void> {
    if (this.savingStatuses.has(video.id)) return;
    this.savingStatuses.add(video.id);
    this.updateView();
    try {
      await firstValueFrom(this.http.patch(`${this.base}/videos/${video.id}/status`, { status }));
      video.status = status;
      if (this.activeVideo?.id === video.id) this.activeVideo.status = status;
      if (this.result?.id === video.id) this.result.status = status;
      for (const item of this.videos) if (item.id === video.id) item.status = status;
      for (const draw of this.draws) if (draw.videoId === video.id) draw.status = status;
      await this.loadStats();
    } catch (e: any) {
      this.error = e.error?.error ?? 'Impossible de modifier le statut.';
    } finally {
      this.savingStatuses.delete(video.id);
      this.updateView();
    }
  }

  toggleWatched(video: PlayableVideo): void {
    void this.setStatus(video, video.status === 'watched' ? 'unwatched' : 'watched');
  }

  toggle(id: string): void {
    this.selected.has(id) ? this.selected.delete(id) : this.selected.add(id);
    this.updateView();
  }

  async bulk(status: Status): Promise<void> {
    if (!this.selected.size) return;
    try {
      await firstValueFrom(
        this.http.patch(`${this.base}/videos/status`, { ids: [...this.selected], status }),
      );
      this.selected.clear();
      await Promise.all([this.loadVideos(), this.loadStats()]);
    } catch (e: any) {
      this.error = e.error?.error ?? 'Impossible de mettre à jour ces vidéos.';
    } finally {
      this.updateView();
    }
  }

  async reset(): Promise<void> {
    const accepted = await this.confirmation.ask({
      title: 'Réinitialiser le visionnage ?',
      message:
        'Toutes vos vidéos seront marquées comme non visionnées, y compris les vidéos ignorées. Vos notes seront conservées.',
      action: 'Réinitialiser',
    });
    if (!accepted) return;
    this.refreshing = true;
    this.updateView();
    try {
      await firstValueFrom(this.http.post(`${this.base}/videos/reset`, {}));
      await this.loadAll();
      this.flash('Historique de visionnage réinitialisé.');
    } catch (e: any) {
      this.error = e.error?.error ?? 'Impossible de réinitialiser l’historique.';
    } finally {
      this.refreshing = false;
      this.updateView();
    }
  }

  async filtersChanged(append = false): Promise<void> {
    try {
      await this.loadVideos(append);
    } catch (e: any) {
      this.error = e.error?.error ?? 'Impossible de charger les vidéos.';
      this.updateView();
    }
  }

  go(page: Exclude<Page, 'player' | 'member'>): void {
    this.closeMenu();
    if (this.page === 'player') this.clearPlayerState();
    void this.router.navigate(['/', page]);
    if (window.scrollY > 0) window.scrollTo(0, 0);
  }

  private closeMenu(): void {
    const dialog = this.menu?.nativeElement;
    if (dialog?.open) dialog.close();
  }

  @HostListener('window:resize')
  onResize(): void {
    if (this.menu?.nativeElement.open && !window.matchMedia('(max-width: 920px)').matches) {
      this.closeMenu();
    }
  }

  toggleTheme(): void {
    this.dark = !this.dark;
    localStorage.setItem(darkThemeStorageKey, String(this.dark));
    document.body.classList.toggle('dark', this.dark);
    this.updateView();
  }

  async openPlayer(video: PlayableVideo): Promise<void> {
    if (!/^[\w-]{11}$/.test(video.id)) {
      this.error = 'Identifiant YouTube invalide.';
      this.updateView();
      return;
    }
    if (this.page !== 'player') {
      this.previousPage = this.page;
      this.previousScrollY = window.scrollY;
    }
    this.activeVideo = video;
    this.page = 'player';
    this.updateView();
    await this.router.navigate(['/player', video.id], { queryParams: { from: this.previousPage } });
  }

  async loadPlayerRoute(videoId: string, fromPage: string | null): Promise<void> {
    const validPages: Exclude<Page, 'player'>[] = [
      'dashboard',
      'channels',
      'clash',
      'draw',
      'videos',
      'history',
    ];
    this.previousPage = validPages.includes(fromPage as Exclude<Page, 'player'>)
      ? (fromPage as Exclude<Page, 'player'>)
      : 'dashboard';
    if (this.activeVideo?.id === videoId) {
      if (!this.playerUrl) {
        this.preparePlayer(this.activeVideo);
      }
      return;
    }
    this.clearPlayerState();
    try {
      const video = await firstValueFrom(this.http.get<Video>(`${this.base}/videos/${videoId}`));
      this.activeVideo = video;
      this.preparePlayer(video);
    } catch (e: any) {
      this.error = e.error?.error ?? 'Impossible de charger cette vidéo.';
      this.updateView();
    }
  }

  private preparePlayer(video: PlayableVideo): void {
    this.playerErrorMessage = '';
    this.page = 'player';
    const url = new URL(`https://www.youtube-nocookie.com/embed/${video.id}`);
    url.searchParams.set('autoplay', '1');
    url.searchParams.set('playsinline', '1');
    url.searchParams.set('enablejsapi', '1');
    url.searchParams.set('origin', window.location.origin);
    this.playerUrl = this.sanitizer.bypassSecurityTrustResourceUrl(url.toString());
    this.updateView();
    if (window.scrollY > 0) window.scrollTo(0, 0);
  }

  async attachPlayerFrame(iframe: HTMLIFrameElement): Promise<void> {
    const video = this.activeVideo;
    if (!video) return;
    try {
      const yt = await this.loadYouTubeIframeApi();
      if (this.activeVideo === video && this.page === 'player' && iframe.isConnected) {
        this.attachYoutubePlayer(yt, iframe, video.id);
      }
    } catch {
      // The embedded player has its own controls even when the API fails to load.
    }
  }

  closePlayer(): void {
    this.clearPlayerState();
    void this.router.navigate(['/', this.previousPage]);
    if (this.previousScrollY > 0) {
      window.setTimeout(() => window.scrollTo(0, this.previousScrollY), 0);
    }
  }

  private clearPlayerState(): void {
    this.youtubePlayer?.destroy();
    this.youtubePlayer = null;
    this.activeVideo = null;
    this.playerUrl = null;
    this.playerErrorMessage = '';
    this.updateView();
  }

  get youtubeWatchUrl(): string {
    return this.activeVideo
      ? `https://www.youtube.com/watch?v=${encodeURIComponent(this.activeVideo.id)}`
      : '';
  }

  get pageTitle(): string {
    const labels: Record<Page, string> = {
      dashboard: 'Vue d’ensemble',
      channels: 'Chaînes',
      draw: 'Tirage au sort',
      videos: 'Toutes les vidéos',
      history: 'Historique',
      profile: 'Mon profil',
      clash: 'Clash',
      member: 'Profil Clash',
      player: 'Lecture vidéo',
    };
    return labels[this.page];
  }

  get previousPageLabel(): string {
    const labels: Record<Exclude<Page, 'player'>, string> = {
      dashboard: 'Vue d’ensemble',
      channels: 'Chaînes',
      draw: 'Tirage au sort',
      videos: 'Toutes les vidéos',
      history: 'Historique',
      profile: 'Mon profil',
      clash: 'Clash',
      member: 'Profil Clash',
    };
    return labels[this.previousPage];
  }

  private loadYouTubeIframeApi(): Promise<YouTubeApi> {
    if (window.YT?.Player) return Promise.resolve(window.YT);
    if (this.youtubeApiPromise) return this.youtubeApiPromise;

    this.youtubeApiPromise = new Promise<YouTubeApi>((resolve, reject) => {
      const previousCallback = window.onYouTubeIframeAPIReady;
      const timeout = window.setTimeout(
        () => reject(new Error('YouTube IFrame API timed out.')),
        15000,
      );
      window.onYouTubeIframeAPIReady = () => {
        try {
          previousCallback?.();
        } catch {
          /* another consumer callback must not block this player */
        }
        if (window.YT?.Player) {
          window.clearTimeout(timeout);
          resolve(window.YT);
        } else {
          window.clearTimeout(timeout);
          reject(new Error('YouTube IFrame API did not initialize.'));
        }
      };

      let script = document.querySelector<HTMLScriptElement>(
        'script[src="https://www.youtube.com/iframe_api"]',
      );
      const needsAppend = !script;
      if (!script) {
        script = document.createElement('script');
        script.src = 'https://www.youtube.com/iframe_api';
        script.async = true;
      }
      script.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error('Unable to load YouTube IFrame API.'));
      };
      if (needsAppend) document.head.appendChild(script);
    }).catch((error) => {
      this.youtubeApiPromise = null;
      throw error;
    });
    return this.youtubeApiPromise;
  }

  private attachYoutubePlayer(yt: YouTubeApi, iframe: HTMLIFrameElement, videoId: string): void {
    this.youtubePlayer?.destroy();
    let playbackStarted = false;
    const markPlaybackStarted = (player: YouTubePlayer, state: number) => {
      const video = this.activeVideo;
      if (
        playbackStarted ||
        state !== yt.PlayerState.PLAYING ||
        player !== this.youtubePlayer ||
        this.page !== 'player' ||
        video?.id !== videoId
      )
        return;
      // Resuming playback must respect a manual undo in this player.
      playbackStarted = true;
      if (video.status !== 'watched') void this.setStatus(video, 'watched');
    };
    this.youtubePlayer = new yt.Player(iframe, {
      events: {
        // Playback can start before the API connects to the iframe.
        onReady: ({ target }) => {
          if (target === this.youtubePlayer) markPlaybackStarted(target, target.getPlayerState());
        },
        onStateChange: ({ target, data }) => markPlaybackStarted(target, data),
        onError: (event) => {
          if (event.target !== this.youtubePlayer || this.activeVideo?.id !== videoId) return;
          this.playerErrorMessage = this.youtubeErrorMessage(event.data);
          this.updateView();
        },
      },
    });
  }

  private youtubeErrorMessage(code: number): string {
    if (code === 101 || code === 150)
      return 'Le propriétaire de la vidéo interdit sa lecture intégrée.';
    if (code === 100) return 'Cette vidéo est indisponible ou privée.';
    if (code === 153) return 'YouTube ne peut pas vérifier l’origine de la lecture intégrée.';
    if (code === 5) return 'Cette vidéo ne peut pas être lue dans le lecteur intégré.';
    return 'YouTube a refusé la lecture intégrée de cette vidéo.';
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.menu?.nativeElement.open || this.confirmation.pending()) return;
    if (this.activeVideo) this.closePlayer();
  }

  flash(message: string): void {
    this.notice = message;
    this.updateView();
    setTimeout(() => {
      this.notice = '';
      this.updateView();
    }, 3000);
  }

  duration(seconds: number): string {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = seconds % 60;
    return hours
      ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
      : `${minutes}:${String(remainder).padStart(2, '0')}`;
  }

  get watched(): number {
    return this.stats.watched;
  }
  get unwatched(): number {
    return this.stats.unwatched;
  }
  get ignored(): number {
    return this.stats.ignored;
  }
  get total(): number {
    return this.stats.total;
  }
}
