import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  ViewChild,
  inject,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { PageContext } from '../page-context';
import { RatingBadge, ratingLabel } from '../rating-badge';
import { CommunityRating } from '../community-rating';

@Component({
  selector: 'app-player-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Default,
  imports: [DatePipe, RatingBadge, CommunityRating],
  templateUrl: './player-page.html',
  styleUrl: './player-page.scss',
})
export class PlayerPage extends PageContext {
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  readonly ratingLabel = ratingLabel;
  previewRating: number | null = null;
  tooltipX = 0;

  get selectedRating(): number | null {
    const video = this.vm.activeVideo;
    if (!video) return null;
    const pending = this.vm.pendingRatings.get(video.id);
    return pending === undefined ? (video.rating ?? null) : pending;
  }

  rate(value: number | null): void {
    this.previewRating = null;
    if (this.vm.activeVideo) void this.vm.setRating(this.vm.activeVideo, value);
  }

  @ViewChild('youtubePlayerFrame')
  set youtubePlayerFrame(ref: ElementRef<HTMLIFrameElement> | undefined) {
    if (ref) void this.vm.attachPlayerFrame(ref.nativeElement);
  }

  constructor() {
    super();
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      this.previewRating = null;
      const videoId = params.get('id');
      if (videoId) {
        void this.vm.loadPlayerRoute(videoId, this.route.snapshot.queryParamMap.get('from'));
      }
    });
  }
}
