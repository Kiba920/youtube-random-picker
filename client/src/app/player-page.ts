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
import { PageContext } from './page-context';

@Component({
  selector: 'app-player-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Default,
  imports: [DatePipe],
  templateUrl: './player-page.html',
})
export class PlayerPage extends PageContext {
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);

  @ViewChild('youtubePlayerFrame')
  set youtubePlayerFrame(ref: ElementRef<HTMLIFrameElement> | undefined) {
    if (ref) this.vm.attachPlayerFrame(ref.nativeElement);
  }

  constructor() {
    super();
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      const videoId = params.get('id');
      if (videoId) {
        void this.vm.loadPlayerRoute(videoId, this.route.snapshot.queryParamMap.get('from'));
      }
    });
  }
}
