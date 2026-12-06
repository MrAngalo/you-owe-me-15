import { CurrencyPipe, formatDate } from '@angular/common';
import {
    Component,
    ElementRef,
    Injector,
    afterNextRender,
    computed,
    inject,
    signal,
    viewChild
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { IconComponent } from '../../shared/icon/icon.component';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import {
    ReceiptDetail,
    ReceiptService,
    STATUS_LABELS
} from '../../shared/receipt.service';

interface Person {
    id: number;
    name: string;
    color: string;
}

@Component({
    selector: 'app-split-page',
    imports: [CurrencyPipe, RouterLink, IconComponent, PageHeaderComponent],
    templateUrl: './split-page.component.html',
    styleUrl: './split-page.component.scss'
})
export class SplitPageComponent {
    private readonly injector = inject(Injector);
    private readonly nameInput =
        viewChild<ElementRef<HTMLInputElement>>('friendName');
    private nextPersonId = 1;
    private readonly colors = [
        'bg-ocean text-white dark:bg-gold dark:text-midnight',
        'bg-lime text-teal dark:bg-leaf dark:text-midnight',
        'bg-red text-white dark:bg-coral dark:text-midnight',
        'bg-teal text-white dark:bg-frost dark:text-midnight'
    ];

    private readonly receipts = inject(ReceiptService);
    private readonly router = inject(Router);

    protected readonly receiptId =
        inject(ActivatedRoute).snapshot.paramMap.get('id')!;
    // Stays null until the server answers
    protected readonly receipt = signal<ReceiptDetail | null>(null);
    protected readonly statusLabels = STATUS_LABELS;

    /*
     * Not stored yet, so the page keeps them on its own:
     * - People: only the owner is known. receipt_participants exists but no route reads or
     *   writes it, so added friends vanish on reload.
     * - Allocations: nothing records who has which part of a line, so every share and the
     *   allocated amount stay at zero.
     */
    protected readonly people = signal<Person[]>([
        {
            id: 0,
            name: 'You',
            color: 'bg-green text-white dark:bg-leaf dark:text-midnight'
        }
    ]);
    protected readonly editingPerson = signal<number | null>(null);
    protected readonly expandedItem = signal<number | null>(null);

    /*
     * Items first, then the adjustments, each as one line to allocate. Lines have no quantity
     * in the database, so every one counts as 1
     */
    protected readonly items = computed(() => {
        const receipt = this.receipt();
        if (!receipt) {
            return [];
        }
        return [
            ...receipt.items.map((item) => ({
                name: item.description,
                amountCents: item.priceCents
            })),
            ...receipt.adjustments.map((adjustment) => ({
                name: adjustment.name,
                amountCents: adjustment.amountCents
            }))
        ].map((line, id) => ({ id, quantity: 1, ...line }));
    });
    // The receipt route does not send the total, so it is summed from the lines
    protected readonly totalCents = computed(() =>
        this.items().reduce((sum, item) => sum + item.amountCents, 0)
    );
    protected readonly date = computed(() => {
        const receipt = this.receipt();
        return receipt ? formatDate(receipt.receiptDate, 'MMM d', 'en-US') : '';
    });

    constructor() {
        this.receipts
            .get(this.receiptId)
            .pipe(takeUntilDestroyed())
            .subscribe({
                next: (receipt) => this.receipt.set(receipt),
                // A receipt that is gone or cannot be read has nothing to split
                error: () =>
                    this.router.navigateByUrl('/dashboard', {
                        replaceUrl: true
                    })
            });
    }

    protected addFriend(): void {
        const id = this.nextPersonId++;
        this.people.update((people) => [
            ...people,
            { id, name: '', color: this.colors[(id - 1) % this.colors.length] }
        ]);
        this.editName(id);
    }

    protected editName(id: number): void {
        this.editingPerson.set(id);
        afterNextRender(
            () => {
                const input = this.nameInput()?.nativeElement;
                input?.focus();
                input?.select();
            },
            { injector: this.injector }
        );
    }

    protected saveName(id: number, value: string): void {
        this.people.update((people) =>
            people.map((person) =>
                person.id === id
                    ? { ...person, name: value.trim() || 'Friend' }
                    : person
            )
        );
        this.editingPerson.set(null);
    }

    protected removeFriend(id: number): void {
        if (id === 0) {
            return;
        }
        this.people.update((people) =>
            people.filter((person) => person.id !== id)
        );
        if (this.editingPerson() === id) {
            this.editingPerson.set(null);
        }
    }

    protected toggleItem(id: number): void {
        this.expandedItem.update((current) => (current === id ? null : id));
    }
}
