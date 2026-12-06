import { formatCurrency, formatDate } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { IconComponent, IconName } from '../../shared/icon/icon.component';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import {
    Receipt,
    ReceiptService,
    ReceiptStatus,
    STATUS_LABELS
} from '../../shared/receipt.service';

const LOCALE = 'en-US';

// What each status looks like on a card, and which filter button it is counted under
type ReceiptFilter = 'all' | 'draft' | 'ready' | 'done';

interface StatusStyle {
    label: string;
    icon: IconName;
    tone: 'green' | 'ocean' | 'muted';
    filter: Exclude<ReceiptFilter, 'all'>;
}

const STATUS_STYLES: Record<ReceiptStatus, StatusStyle> = {
    draft: {
        label: STATUS_LABELS.draft,
        icon: 'pencil',
        tone: 'muted',
        filter: 'draft'
    },
    ready: {
        label: STATUS_LABELS.ready,
        icon: 'check',
        tone: 'green',
        filter: 'ready'
    },
    finalized: {
        label: STATUS_LABELS.finalized,
        icon: 'lock',
        tone: 'ocean',
        filter: 'done'
    },
    settled: {
        label: STATUS_LABELS.settled,
        icon: 'wallet',
        tone: 'green',
        filter: 'done'
    }
};

const FILTERS: { value: ReceiptFilter; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'draft', label: 'Drafts' },
    { value: 'ready', label: 'Ready' },
    { value: 'done', label: 'Finalized & settled' }
];

// Everything a card shows, already formatted
interface ReceiptCard {
    id: string;
    name: string;
    total: string;
    style: StatusStyle;
    // Shown under the name
    details: string;
}

function shortDate(date: string): string {
    return formatDate(date, 'MMM d', LOCALE);
}

function pluralize(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function toCard(receipt: Receipt): ReceiptCard {
    const total = formatCurrency(receipt.totalCents / 100, LOCALE, '$', 'USD');
    const details = [shortDate(receipt.createdAt)];
    // Only worth saying when others are on the receipt
    if (receipt.people > 1) {
        details.unshift(`${receipt.people} people`);
    }

    return {
        id: receipt.id,
        name: receipt.name,
        total,
        style: STATUS_STYLES[receipt.status],
        details: details.join(' · ')
    };
}

@Component({
    selector: 'app-dashboard-page',
    imports: [IconComponent, PageHeaderComponent, RouterLink],
    templateUrl: './dashboard-page.component.html',
    styleUrl: './dashboard-page.component.scss'
})
export class DashboardPageComponent {
    private readonly receiptService = inject(ReceiptService);

    // Stays null until the server answers
    private readonly receipts = signal<Receipt[] | null>(null);
    protected readonly failed = signal(false);
    protected readonly filter = signal<ReceiptFilter>('all');

    protected readonly cards = computed(
        () => this.receipts()?.map(toCard) ?? null
    );

    protected readonly visibleCards = computed(() =>
        this.cards()?.filter(
            (card) =>
                this.filter() === 'all' || card.style.filter === this.filter()
        )
    );

    // Buttons with how many receipts each one shows
    protected readonly filters = computed(() =>
        FILTERS.map(({ value, label }) => ({
            value,
            label,
            count: (this.cards() ?? []).filter(
                (card) => value === 'all' || card.style.filter === value
            ).length
        }))
    );

    protected readonly summary = computed(() =>
        pluralize(this.cards()?.length ?? 0, 'receipt')
    );

    constructor() {
        this.load();
    }

    protected load(): void {
        this.failed.set(false);
        this.receiptService.list().subscribe({
            next: (receipts) => this.receipts.set(receipts),
            // A 401 never gets here, the interceptor sends the user to sign in
            error: () => this.failed.set(true)
        });
    }
}
