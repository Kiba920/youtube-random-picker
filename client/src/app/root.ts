import { Component, ViewEncapsulation } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { readDarkTheme } from './theme';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet],
  template: '<router-outlet />',
  styleUrls: ['./app.scss', './auth/account.scss'],
  encapsulation: ViewEncapsulation.None,
})
export class Root {
  constructor() {
    document.body.classList.toggle('dark', readDarkTheme());
  }
}
