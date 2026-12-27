import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { PageContext } from '../page-context';

@Component({
  selector: 'app-history-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Default,
  imports: [DatePipe],
  templateUrl: './history-page.html',
})
export class HistoryPage extends PageContext {}
