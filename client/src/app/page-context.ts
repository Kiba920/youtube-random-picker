import { Signal, inject } from '@angular/core';
import { ROUTER_OUTLET_DATA } from '@angular/router';
import type { App } from './app';

export abstract class PageContext {
  private readonly outletContext = inject(ROUTER_OUTLET_DATA) as Signal<App>;

  get vm(): App {
    return this.outletContext();
  }
}
