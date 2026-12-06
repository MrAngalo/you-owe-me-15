import { Injectable, signal } from '@angular/core';

// What a question needs. Button names say what they do, such as Cancel and Delete receipt
export interface ConfirmOptions {
    title: string;
    message: string;
    cancel: string;
    confirm: string;
}

interface ConfirmRequest extends ConfirmOptions {
    resolve: (confirmed: boolean) => void;
}

/*
 * Asks the person to confirm something before it happens. The question is shown by the
 * ConfirmDialogComponent in the root component, so any page, service or guard can ask
 */
@Injectable({ providedIn: 'root' })
export class ConfirmService {
    private readonly asking = signal<ConfirmRequest | null>(null);
    // The question on screen, null when there is none
    readonly request = this.asking.asReadonly();

    /*
     * Answers true when the person confirms, and false when they cancel, press Escape or leave
     * the page. One question shows at a time, so a question asked while another is open is
     * answered false
     */
    confirm(options: ConfirmOptions): Promise<boolean> {
        if (this.asking()) {
            return Promise.resolve(false);
        }
        return new Promise((resolve) =>
            this.asking.set({ ...options, resolve })
        );
    }

    // Closes the question on screen with the answer. Does nothing when there is none
    answer(confirmed: boolean): void {
        const request = this.asking();
        this.asking.set(null);
        request?.resolve(confirmed);
    }
}
