import { CurrencyPipe, formatDate } from '@angular/common';
import { HttpErrorResponse, HttpStatusCode } from '@angular/common/http';
import {
    Component,
    DestroyRef,
    HostListener,
    computed,
    inject,
    signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom, forkJoin, timer } from 'rxjs';
import { IconComponent } from '../../shared/icon/icon.component';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import {
    MIN_SAVE_MS,
    ReceiptDetail,
    ReceiptService,
    STATUS_LABELS,
    Split
} from '../../shared/receipt.service';
import { FRIEND_COLORS, linesOf, payments } from '../../shared/split-math';

interface Friend {
    id: string;
    name: string;
    color: string;
    // What the friend pays in all, in cents
    cents: number;
}

// What a person pays of one line, with the percent of the line it is
interface Charge {
    name: string;
    percent: number;
    cents: number;
}

@Component({
    selector: 'app-summary-page',
    imports: [CurrencyPipe, RouterLink, IconComponent, PageHeaderComponent],
    templateUrl: './summary-page.component.html',
    styleUrl: './summary-page.component.scss'
})
export class SummaryPageComponent {
    private readonly receipts = inject(ReceiptService);
    private readonly router = inject(Router);
    private readonly destroyRef = inject(DestroyRef);
    private hasLeft = false;
    // Set when the page sends itself away, which is not leaving with changes that were lost
    private discarding = false;

    protected readonly receiptId =
        inject(ActivatedRoute).snapshot.paramMap.get('id')!;
    // Stays null until the server answers
    protected readonly receipt = signal<ReceiptDetail | null>(null);
    private readonly split = signal<Split>({ people: [], allocations: [] });
    protected readonly statusLabels = STATUS_LABELS;

    // The ids of the friends marked as paid
    protected readonly paidIds = signal<ReadonlySet<string>>(new Set());
    protected readonly expandedFriend = signal<string | null>(null);
    protected readonly busy = signal(false);
    // Why the paid friends could not be saved
    protected readonly problem = signal<string | null>(null);

    // What the page held when it was loaded or last saved, to tell if anything changed since
    private readonly savedState = signal('');
    // The paid friends as one text, in a fixed order, so two equal pages give equal texts
    private readonly state = computed(() => [...this.paidIds()].sort().join());

    private readonly lines = computed(() => {
        const receipt = this.receipt();
        return receipt ? linesOf(receipt) : [];
    });
    // The receipt route does not send the total, so it is summed from the lines
    protected readonly totalCents = computed(() =>
        this.lines().reduce((sum, line) => sum + line.amountCents, 0)
    );

    /*
     * What each person pays in all, and which lines it comes from. A person is null for the owner.
     * A line a person pays nothing of is not listed for them
     */
    private readonly shares = computed(() => {
        const totals = new Map<string | null, number>();
        const charges = new Map<string | null, Charge[]>();
        for (const line of this.lines()) {
            const shares = this.split().allocations.filter(
                (share) => share.lineId === line.id
            );
            for (const [personId, cents] of payments(
                line.amountCents,
                shares
            )) {
                totals.set(personId, (totals.get(personId) ?? 0) + cents);
                if (cents !== 0) {
                    charges.set(personId, [
                        ...(charges.get(personId) ?? []),
                        {
                            name: line.name,
                            // Every person in the payments has a share of the line
                            percent: shares.find(
                                (share) => share.personId === personId
                            )!.percent,
                            cents
                        }
                    ]);
                }
            }
        }
        return { totals, charges };
    });

    // The friends, who pays the most first. Friends who pay the same stay in the split's order
    protected readonly friends = computed<Friend[]>(() =>
        this.split()
            .people.map((person, index) => ({
                id: person.id!,
                name: person.name,
                color: FRIEND_COLORS[index % FRIEND_COLORS.length],
                cents: this.shares().totals.get(person.id!) ?? 0
            }))
            .sort((a, b) => b.cents - a.cents)
    );
    // A friend who pays nothing has nothing to mark as paid
    protected readonly debtors = computed(() =>
        this.friends().filter((friend) => friend.cents !== 0)
    );
    protected readonly ownerCents = computed(
        () => this.shares().totals.get(null) ?? 0
    );
    protected readonly friendsCents = computed(() =>
        this.debtors().reduce((sum, friend) => sum + friend.cents, 0)
    );
    protected readonly owedCents = computed(() =>
        this.debtors()
            .filter((friend) => !this.paidIds().has(friend.id))
            .reduce((sum, friend) => sum + friend.cents, 0)
    );
    protected readonly collected = computed(
        () =>
            this.debtors().length > 0 &&
            this.debtors().every((friend) => this.paidIds().has(friend.id))
    );
    // What nobody pays. The server does not accept a line over 100%, so this is never negative
    protected readonly unaccountedCents = computed(
        () => this.totalCents() - this.ownerCents() - this.friendsCents()
    );
    protected readonly date = computed(() => {
        const receipt = this.receipt();
        return receipt ? formatDate(receipt.receiptDate, 'MMM d', 'en-US') : '';
    });

    constructor() {
        this.destroyRef.onDestroy(() => (this.hasLeft = true));
        forkJoin([
            this.receipts.get(this.receiptId),
            this.receipts.getSplit(this.receiptId)
        ])
            .pipe(takeUntilDestroyed())
            .subscribe({
                next: ([receipt, split]) => {
                    this.split.set(split);
                    this.paidIds.set(
                        new Set(
                            split.people
                                .filter((person) => person.paid)
                                .map((person) => person.id!)
                        )
                    );
                    this.savedState.set(this.state());
                    this.receipt.set(receipt);
                },
                // A receipt that is gone or cannot be read has nothing to sum up
                error: () => this.leaveForDashboard()
            });
    }

    private leaveForDashboard(): void {
        this.discarding = true;
        this.router.navigateByUrl('/dashboard', { replaceUrl: true });
    }

    // Used by the route guard, which asks before the page is left with changes
    hasUnsavedChanges(): boolean {
        return (
            !this.discarding &&
            this.receipt() !== null &&
            this.state() !== this.savedState()
        );
    }

    // Closing the tab or reloading asks too, in the words of the browser
    @HostListener('window:beforeunload', ['$event'])
    protected warnBeforeUnload(event: BeforeUnloadEvent): void {
        if (this.hasUnsavedChanges()) {
            event.preventDefault();
        }
    }

    protected isPaid(id: string): boolean {
        return this.paidIds().has(id);
    }

    protected setPaid(id: string, paid: boolean): void {
        this.paidIds.update((ids) => {
            const next = new Set(ids);
            if (paid) {
                next.add(id);
            } else {
                next.delete(id);
            }
            return next;
        });
    }

    // Shows or hides the lines a friend's amount is made of
    protected toggleFriend(id: string): void {
        if (!this.shares().charges.has(id)) {
            return;
        }
        this.expandedFriend.update((current) => (current === id ? null : id));
    }

    protected chargesOf(id: string): Charge[] {
        return this.shares().charges.get(id) ?? [];
    }

    // Saves who is paid and stays on the page, for at least a moment so the save shows
    protected async save(): Promise<void> {
        if (this.busy() || this.hasLeft) {
            return;
        }
        this.busy.set(true);
        this.problem.set(null);
        // The page stays editable while it saves, so these are what was sent
        const sentState = this.state();
        const sent = [...this.paidIds()];
        try {
            await Promise.all([
                firstValueFrom(
                    this.receipts
                        .savePaid(this.receiptId, sent)
                        .pipe(takeUntilDestroyed(this.destroyRef))
                ),
                firstValueFrom(timer(MIN_SAVE_MS))
            ]);
            this.savedState.set(sentState);
        } catch (error) {
            if (this.hasLeft) {
                return;
            }
            if (
                error instanceof HttpErrorResponse &&
                error.status === HttpStatusCode.NotFound
            ) {
                this.leaveForDashboard();
                return;
            }
            // A 401 never gets here, the interceptor sends the user to sign in
            this.problem.set(
                error instanceof HttpErrorResponse &&
                    error.status === HttpStatusCode.BadRequest &&
                    typeof error.error?.error === 'string'
                    ? error.error.error
                    : 'Something went wrong on our end. Please try again later.'
            );
        }
        this.busy.set(false);
    }
}
