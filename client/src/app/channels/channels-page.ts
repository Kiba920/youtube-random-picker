import { DatePipe, DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PageContext } from '../page-context';

@Component({
  selector: 'app-channels-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Default,
  imports: [DatePipe, DecimalPipe, FormsModule],
  styleUrl: './channels-page.scss',
  templateUrl: './channels-page.html',
})
export class ChannelsPage extends PageContext {}
