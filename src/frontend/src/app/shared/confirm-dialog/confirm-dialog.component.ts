import {
    Component,
    ElementRef,
    effect,
    inject,
    viewChild
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationStart, Router } from '@angular/router';
import { filter } from 'rxjs';
import { ConfirmService } from '../confirm.service';

/*
 * Shows the question ConfirmService is asking. It is placed once, in the root component, and
 * has no inputs of its own
 */
@Component({
    selector: 'app-confirm-dialog',
    templateUrl: './confirm-dialog.component.html'
})
export class ConfirmDialogComponent {
    private readonly confirmation = inject(ConfirmService);
    private readonly dialog =
        viewChild<ElementRef<HTMLDialogElement>>('dialog');
    protected readonly request = this.confirmation.request;

    constructor() {
        effect(() => {
            const dialog = this.dialog()?.nativeElement;
            if (!dialog) {
                return;
            }
            if (this.request()) {
                if (!dialog.open) {
                    dialog.showModal();
                }
            } else if (dialog.open) {
                dialog.close();
            }
        });

        // A question about a page is no longer asked once the person goes to another one
        inject(Router)
            .events.pipe(
                filter((event) => event instanceof NavigationStart),
                takeUntilDestroyed()
            )
            .subscribe(() => this.answer(false));
    }

    // Escape closes the dialog by itself, which counts as cancel
    protected answer(confirmed: boolean): void {
        this.confirmation.answer(confirmed);
    }
}
