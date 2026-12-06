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
    SplitDetail
} from '../../shared/receipt.service';
import { FRIEND_COLORS, WHOLE_LINE, payments } from '../../shared/split-math';

interface Friend {
    id: string;
    name: string;
    color: string;
    // What the friend pays in all, in cents. Below zero when the owner owes the friend
    cents: number;
}

const CONFETTI_PIECES = 40;
// A bit's delay and duration reach 3.25 seconds at the most, so it is gone by then
const CONFETTI_MS = 3500;
const CONFETTI_COLORS = [
    'bg-lime',
    'bg-gold',
    'bg-ocean',
    'bg-coral',
    'bg-leaf',
    'bg-green',
    'bg-red',
    'bg-teal'
];

// One bit of confetti. The numbers are set as CSS values, the animation is in the stylesheet
interface ConfettiBit {
    id: number;
    // Shot from the bottom right corner when set, the bottom left otherwise
    right: boolean;
    color: string;
    // How far it travels toward the middle, and how high it flies
    across: string;
    rise: string;
    spin: string;
    delay: string;
    duration: string;
    width: number;
    height: number;
}

function between(least: number, most: number): number {
    return least + Math.random() * (most - least);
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
    // The lines are the ones the shares were read against, so the two always match
    private readonly split = signal<SplitDetail>({
        people: [],
        allocations: [],
        lines: []
    });
    protected readonly statusLabels = STATUS_LABELS;

    // The ids of the friends marked as paid
    protected readonly paidIds = signal<ReadonlySet<string>>(new Set());
    protected readonly expandedFriend = signal<string | null>(null);
    protected readonly busy = signal(false);
    // Why the paid friends could not be saved
    protected readonly problem = signal<string | null>(null);
    // The confetti in the air, empty when there is none
    protected readonly confetti = signal<ConfettiBit[]>([]);
    private confettiTimer: ReturnType<typeof setTimeout> | undefined;
    private nextBitId = 0;

    // What the page held when it was loaded or last saved, to tell if anything changed since
    private readonly savedState = signal('');
    // What a save in flight is writing, null when none is. The server may already hold it
    private pendingState: string | null = null;
    // The paid friends as one text, in a fixed order, so two equal pages give equal texts
    private readonly state = computed(() => [...this.paidIds()].sort().join());

    private readonly lines = computed(() => this.split().lines);
    // The receipt routes do not send the total, so it is summed from the lines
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
        let unallocated = 0;
        for (const line of this.lines()) {
            const shares = this.split().allocations.filter(
                (share) => share.lineId === line.id
            );
            const allocated = shares.reduce(
                (sum, share) => sum + share.percent,
                0
            );
            // A line that costs nothing has nothing left to allocate
            if (allocated !== WHOLE_LINE && line.amountCents !== 0) {
                unallocated++;
            }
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
        return { totals, charges, unallocated };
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
    protected readonly charged = computed(() =>
        this.friends().filter((friend) => friend.cents !== 0)
    );
    // Friends who owe the owner, and friends the owner owes, for a discount that is theirs
    private readonly debtors = computed(() =>
        this.friends().filter((friend) => friend.cents > 0)
    );
    private readonly creditors = computed(() =>
        this.friends().filter((friend) => friend.cents < 0)
    );
    protected readonly ownerCents = computed(
        () => this.shares().totals.get(null) ?? 0
    );
    // What the friends owe the owner in all, and what of it is not paid yet
    protected readonly friendsCents = computed(() =>
        this.debtors().reduce((sum, friend) => sum + friend.cents, 0)
    );
    protected readonly owedCents = computed(() =>
        this.debtors()
            .filter((friend) => !this.paidIds().has(friend.id))
            .reduce((sum, friend) => sum + friend.cents, 0)
    );
    // What the owner still has to pay back to friends
    protected readonly refundCents = computed(() =>
        this.creditors()
            .filter((friend) => !this.paidIds().has(friend.id))
            .reduce((sum, friend) => sum - friend.cents, 0)
    );
    protected readonly hasDebtors = computed(() => this.debtors().length > 0);
    protected readonly collected = computed(
        () =>
            this.hasDebtors() &&
            this.debtors().every((friend) => this.paidIds().has(friend.id))
    );
    // Every friend with something to pay or get back is marked, which is when the page celebrates
    private readonly settled = computed(
        () =>
            this.charged().length > 0 &&
            this.charged().every((friend) => this.paidIds().has(friend.id))
    );
    // The lines that are not fully allocated. The money of one can hide the money of another
    protected readonly unallocatedLines = computed(
        () => this.shares().unallocated
    );
    // What nobody pays. The server does not accept a line over 100%
    protected readonly unaccountedCents = computed(
        () =>
            this.totalCents() -
            this.ownerCents() -
            this.friends().reduce((sum, friend) => sum + friend.cents, 0)
    );
    protected readonly date = computed(() => {
        const receipt = this.receipt();
        return receipt ? formatDate(receipt.receiptDate, 'MMM d', 'en-US') : '';
    });

    constructor() {
        this.destroyRef.onDestroy(() => {
            this.hasLeft = true;
            clearTimeout(this.confettiTimer);
        });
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
            (this.state() !== this.savedState() ||
                // A save in flight may land after the page is left, whatever it was meant to keep
                (this.pendingState !== null &&
                    this.state() !== this.pendingState))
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

    // Celebrates when this makes everyone paid, not when the page is opened already collected
    protected setPaid(id: string, paid: boolean): void {
        const wasSettled = this.settled();
        this.paidIds.update((ids) => {
            const next = new Set(ids);
            if (paid) {
                next.add(id);
            } else {
                next.delete(id);
            }
            return next;
        });
        if (!wasSettled && this.settled()) {
            this.celebrate();
        }
    }

    // Shoots confetti from both bottom corners, each bit is new so it plays again every time
    private celebrate(): void {
        clearTimeout(this.confettiTimer);
        this.confetti.set(
            Array.from({ length: CONFETTI_PIECES }, (_, index) => {
                const right = index % 2 === 1;
                const across = between(15, 60);
                return {
                    id: this.nextBitId++,
                    right,
                    color: CONFETTI_COLORS[index % CONFETTI_COLORS.length],
                    across: `${right ? -across : across}vw`,
                    rise: `${between(35, 85)}vh`,
                    spin: `${between(360, 1080) * (right ? -1 : 1)}deg`,
                    delay: `${between(0, 0.25)}s`,
                    duration: `${between(2, 3)}s`,
                    width: Math.round(between(6, 10)),
                    height: Math.round(between(10, 16))
                };
            })
        );
        this.confettiTimer = setTimeout(
            () => this.confetti.set([]),
            CONFETTI_MS
        );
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
        this.pendingState = sentState;
        try {
            await Promise.all([
                // What the server holds changes when it answers, not when the timer is up
                firstValueFrom(
                    this.receipts
                        .savePaid(this.receiptId, sent)
                        .pipe(takeUntilDestroyed(this.destroyRef))
                ).then(() => this.savedState.set(sentState)),
                firstValueFrom(timer(MIN_SAVE_MS))
            ]);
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
        } finally {
            this.pendingState = null;
        }
        this.busy.set(false);
    }
}
