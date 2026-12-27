import { DatePipe, DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { PageContext } from '../page-context';

@Component({
  selector: 'app-dashboard-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Default,
  imports: [DatePipe, DecimalPipe],
  templateUrl: './dashboard-page.html',
})
export class DashboardPage extends PageContext {}
