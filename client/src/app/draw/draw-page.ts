import { DatePipe, DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PageContext } from '../page-context';

@Component({
  selector: 'app-draw-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Default,
  imports: [DatePipe, DecimalPipe, FormsModule],
  templateUrl: './draw-page.html',
})
export class DrawPage extends PageContext {}
