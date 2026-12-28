import { DatePipe } from '@angular/common';
import { httpResource } from '@angular/common/http';
import { Component, inject, input, linkedSignal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Clash, clashes, Result } from './clash';
import { ClashAvatar } from './clash-avatar';
import { ClashTree } from './clash-tree';
import { ClashVisibility } from './clash-visibility';

@Component({
  selector: 'app-clash-list',
  imports: [DatePipe, RouterLink, ClashAvatar, ClashTree, ClashVisibility],
  templateUrl: './clash-list.html',
  styleUrl: './clash-list.scss',
})
export class ClashList {
  readonly mode = input<'mine' | 'community' | 'member'>('member');
  private readonly params = toSignal(inject(ActivatedRoute).paramMap, { requireSync: true });
  readonly results = httpResource<Result[]>(() => {
    const path =
      this.mode() === 'member'
        ? 'profiles/' + encodeURIComponent(this.params().get('id') ?? '')
        : this.mode();
    return clashes + '/' + path;
  });
  readonly selected = linkedSignal((): number | null => {
    this.params();
    return null;
  });
  readonly tree = httpResource<Clash>(() =>
    this.selected() ? clashes + '/' + this.selected() : undefined,
  );

  setPublished(id: number, published: boolean) {
    this.results.update((rows) =>
      rows?.map((row) => (row.id === id ? { ...row, published } : row)),
    );
  }
}
