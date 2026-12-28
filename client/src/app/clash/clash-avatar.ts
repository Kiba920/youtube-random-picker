import { Component, input, signal } from '@angular/core';
import { Contestant } from './clash';

@Component({
  selector: 'app-clash-avatar',
  template: `
    @if (channel().thumbnail && failed() !== channel().thumbnail) {
      <img [src]="channel().thumbnail" alt="" (error)="failed.set(channel().thumbnail)" />
    } @else {
      {{ channel().title.slice(0, 1) }}
    }
  `,
  host: { 'aria-hidden': 'true' },
  styles: `
    :host {
      display: grid;
      place-items: center;
      width: var(--diameter, 36px);
      aspect-ratio: 1;
      flex: none;
      border-radius: 50%;
      background: #e8e4ff;
      color: #56409b;
      font: 800 calc(var(--diameter, 36px) * 0.42) / 1 system-ui;
      overflow: hidden;
    }
    img {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
  `,
})
export class ClashAvatar {
  readonly channel = input.required<Contestant>();
  readonly failed = signal('');
}
