import { Component } from '@angular/core';

@Component({
  selector: '[appBrand]',
  host: { class: 'brand' },
  template: `
    <img class="brand-mark" src="tubepick.svg" width="36" height="36" alt="" />
    <span>Tube<span class="brand-light">Pick</span><small>YOUTUBE COMPANION</small></span>
  `,
})
export class Brand {}
