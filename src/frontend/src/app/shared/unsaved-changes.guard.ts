import { inject } from '@angular/core';
import { CanDeactivateFn } from '@angular/router';
import { ConfirmService } from './confirm.service';

// A page that can tell if the person has changed something that was not saved
export interface HasUnsavedChanges {
    hasUnsavedChanges(): boolean;
}

// Asks before a page with changes that were not saved is left for another route
export const unsavedChangesGuard: CanDeactivateFn<HasUnsavedChanges> = (page) =>
    !page.hasUnsavedChanges() ||
    inject(ConfirmService).confirm({
        title: 'Leave without saving?',
        message: 'Changes that were not saved are lost.',
        cancel: 'Stay',
        confirm: 'Leave'
    });
