import { Component, ElementRef, Injectable, inject, input, signal, viewChild } from '@angular/core';

interface ConfirmationOptions {
  title: string;
  message: string;
  action: string;
  sharing?: boolean;
}

@Injectable()
export class Confirmation {
  readonly pending = signal<ConfirmationOptions | null>(null);
  private resolve?: (accepted: boolean) => void;

  ask(options: ConfirmationOptions): Promise<boolean> {
    if (this.pending()) return Promise.resolve(false);
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.pending.set(options);
    });
  }

  answer(accepted: boolean) {
    this.pending.set(null);
    this.resolve?.(accepted);
    this.resolve = undefined;
  }

  ngOnDestroy() {
    this.answer(false);
  }
}

@Component({
  selector: 'app-confirmation',
  templateUrl: './confirmation.html',
  styleUrl: './confirmation.scss',
})
export class ConfirmationDialog {
  readonly options = input.required<ConfirmationOptions>();
  private readonly confirmation = inject(Confirmation);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  ngAfterViewInit() {
    this.dialog().nativeElement.showModal();
  }

  finish(accepted: boolean) {
    this.dialog().nativeElement.close();
    this.confirmation.answer(accepted);
  }
}
