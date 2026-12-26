import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PageContext } from './page-context';

@Component({
  selector: 'app-videos-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Default,
  imports: [DatePipe, FormsModule],
  templateUrl: './videos-page.html',
})
export class VideosPage extends PageContext {}
