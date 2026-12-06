import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { IconComponent } from '../icon/icon.component';

/*
 * The head every page opens with.
 * Eyebrow: the area (Account, Receipts).
 * Title: the action on a task page, or the record's name on a record page.
 * Subtitle: one sentence, an instruction on a task page or a summary on a data page.
 * Buttons that belong to the page go in the [actions] slot.
 */
@Component({
    selector: 'app-page-header',
    imports: [RouterLink, IconComponent],
    templateUrl: './page-header.component.html',
    host: { class: 'block' }
})
export class PageHeaderComponent {
    readonly eyebrow = input.required<string>();
    readonly title = input.required<string>();
    readonly subtitle = input<string>();
    // A link back to where the page was opened from, shown with its label above the head
    readonly backLink = input<string>();
    readonly backLabel = input<string>();
}
