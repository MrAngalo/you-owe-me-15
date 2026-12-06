import { CurrencyPipe, formatDate } from '@angular/common';
import { HttpErrorResponse, HttpStatusCode } from '@angular/common/http';
import {
    Component,
    DestroyRef,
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

// The people besides the owner
const MAX_FRIENDS = 10;

// What a person pays of a line, in whole percents. This much is the whole line
const WHOLE_LINE = 100;

interface Person {
    id: number;
    name: string;
    color: string;
}

// The owner is always the first person, and is not saved with the others
const OWNER: Person = {
    id: 0,
    name: 'You',
    color: 'bg-green text-white dark:bg-leaf dark:text-midnight'
};

interface Allocation {
    // The id of the line, its position
    item: number;
    // The id of the person
    person: number;
    percent: number;
}

function formatPercent(percent: number): string {
    return `${percent}%`;
}

/*
 * What each person pays of a line, in cents. A fully allocated line is shared out to the cent,
 * the people with the largest remainders pay the extra cents. A discount is shared the same way
 */
function payments(cents: number, shares: Allocation[]): Map<number, number> {
    const sign = Math.sign(cents);
    const amount = Math.abs(cents);
    const parts = shares.map((share) => ({
        person: share.person,
        cents: Math.floor((amount * share.percent) / WHOLE_LINE),
        remainder: (amount * share.percent) % WHOLE_LINE
    }));
    const full =
        shares.reduce((sum, share) => sum + share.percent, 0) === WHOLE_LINE;
    if (full) {
        let extra = amount - parts.reduce((sum, part) => sum + part.cents, 0);
        for (const part of [...parts].sort(
            (a, b) => b.remainder - a.remainder
        )) {
            if (extra-- > 0) {
                part.cents++;
            }
        }
    } else {
        for (const part of parts) {
            part.cents += part.remainder * 2 >= WHOLE_LINE ? 1 : 0;
        }
    }
    return new Map(parts.map((part) => [part.person, part.cents * sign]));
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
    private readonly destroyRef = inject(DestroyRef);
    private hasLeft = false;

    protected readonly receiptId =
        inject(ActivatedRoute).snapshot.paramMap.get('id')!;
    // Stays null until the server answers
    protected readonly receipt = signal<ReceiptDetail | null>(null);
    protected readonly statusLabels = STATUS_LABELS;

    protected readonly people = signal<Person[]>([OWNER]);
    // What each person pays of each line. Lines and people with no share have no entry
    protected readonly allocations = signal<Allocation[]>([]);
    protected readonly editingPerson = signal<number | null>(null);
    protected readonly expandedItem = signal<number | null>(null);

    /*
     * Items first, then the adjustments, each as one line to allocate. Lines have no quantity
     * in the database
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
        ].map((line, id) => ({ id, ...line }));
    });
    protected readonly canAddFriend = computed(
        () => this.people().length - 1 < MAX_FRIENDS
    );
    protected readonly busy = signal(false);
    // Why the split could not be saved
    protected readonly problem = signal<string | null>(null);
    // Why a name was not kept
    protected readonly nameProblem = signal<string | null>(null);

    // The receipt route does not send the total, so it is summed from the lines
    protected readonly totalCents = computed(() =>
        this.items().reduce((sum, item) => sum + item.amountCents, 0)
    );
    protected readonly lines = computed(() =>
        this.items().map((item) => {
            const shares = this.allocations().filter(
                (share) => share.item === item.id
            );
            const total = shares.reduce((sum, share) => sum + share.percent, 0);
            let note = 'Not allocated yet';
            if (total > WHOLE_LINE) {
                note = `Over by ${formatPercent(total - WHOLE_LINE)}`;
            } else if (total === WHOLE_LINE) {
                note = 'Fully allocated';
            } else if (total > 0) {
                note = `${formatPercent(WHOLE_LINE - total)} left to allocate`;
            }
            return {
                ...item,
                note,
                over: total > WHOLE_LINE,
                assigned: shares
                    .map(
                        (share) =>
                            `${this.people().find((person) => person.id === share.person)?.name || 'Friend'} ${formatPercent(share.percent)}`
                    )
                    .join(' · ')
            };
        })
    );
    protected readonly overAllocated = computed(() =>
        this.lines().some((line) => line.over)
    );
    // What each person pays in all, in cents
    protected readonly personTotals = computed(() => {
        const totals = new Map<number, number>();
        for (const item of this.items()) {
            const shares = this.allocations().filter(
                (share) => share.item === item.id
            );
            for (const [person, cents] of payments(item.amountCents, shares)) {
                totals.set(person, (totals.get(person) ?? 0) + cents);
            }
        }
        return totals;
    });
    protected readonly allocatedCents = computed(() =>
        [...this.personTotals().values()].reduce((sum, cents) => sum + cents, 0)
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
                    // The people were saved in order, their ids are their places in it
                    this.people.set([
                        OWNER,
                        ...split.people.map((person, index) => ({
                            id: index + 1,
                            name: person.name,
                            color: this.colors[index % this.colors.length]
                        }))
                    ]);
                    this.nextPersonId = split.people.length + 1;
                    this.allocations.set(
                        split.allocations.map((share) => ({
                            item: share.line,
                            person:
                                share.person === null ? 0 : share.person + 1,
                            percent: share.percent
                        }))
                    );
                    this.receipt.set(receipt);
                },
                // A receipt that is gone or cannot be read has nothing to split
                error: () =>
                    this.router.navigateByUrl('/dashboard', {
                        replaceUrl: true
                    })
            });
    }

    protected addFriend(): void {
        this.nameProblem.set(null);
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

    /*
     * Every name is different, whatever the case. A blank name or one that is taken is not kept:
     * a new person is removed, and a person who has a name keeps it
     */
    protected saveName(id: number, value: string): void {
        this.editingPerson.set(null);
        this.nameProblem.set(null);
        const person = this.people().find((other) => other.id === id);
        if (!person) {
            return;
        }
        const name = value.trim();
        const taken = this.people().some(
            (other) =>
                name !== '' &&
                other.id !== id &&
                other.name.toLowerCase() === name.toLowerCase()
        );
        if (name && !taken) {
            this.people.update((people) =>
                people.map((other) =>
                    other.id === id ? { ...other, name } : other
                )
            );
            return;
        }
        if (taken) {
            this.nameProblem.set('Every person needs a different name');
        }
        if (!person.name) {
            this.removeFriend(id);
        }
    }

    protected removeFriend(id: number): void {
        if (id === 0) {
            return;
        }
        this.people.update((people) =>
            people.filter((person) => person.id !== id)
        );
        this.allocations.update((shares) =>
            shares.filter((share) => share.person !== id)
        );
        if (this.editingPerson() === id) {
            this.editingPerson.set(null);
        }
    }

    protected toggleItem(id: number): void {
        this.expandedItem.update((current) => (current === id ? null : id));
    }

    // What a person pays of a line, in percent, for the field. Empty when nothing is allocated
    protected percentOf(item: number, person: number): string {
        const share = this.allocations().find(
            (other) => other.item === item && other.person === person
        );
        return share ? String(share.percent) : '';
    }

    // The field holds a whole percent, a blank or invalid one is nothing
    protected setPercent(item: number, person: number, text: string): void {
        const percent = Number.parseFloat(text);
        const rounded = Number.isFinite(percent)
            ? Math.min(WHOLE_LINE, Math.max(0, Math.round(percent)))
            : 0;
        this.allocations.update((shares) => [
            ...shares.filter(
                (share) => share.item !== item || share.person !== person
            ),
            ...(rounded > 0 ? [{ item, person, percent: rounded }] : [])
        ]);
    }

    private toSplit(): Split {
        const others = this.people().filter((person) => person.id !== OWNER.id);
        return {
            people: others.map(({ name }) => ({ name })),
            allocations: this.allocations().map((share) => ({
                line: share.item,
                person:
                    share.person === OWNER.id
                        ? null
                        : others.findIndex(({ id }) => id === share.person),
                percent: share.percent
            }))
        };
    }

    // Saves the split and stays on the page, for at least a moment so the save shows
    protected async save(): Promise<void> {
        if (this.busy() || this.hasLeft || this.overAllocated()) {
            return;
        }
        this.busy.set(true);
        this.problem.set(null);
        try {
            await Promise.all([
                firstValueFrom(
                    this.receipts
                        .saveSplit(this.receiptId, this.toSplit())
                        .pipe(takeUntilDestroyed(this.destroyRef))
                ),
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
                this.router.navigateByUrl('/dashboard', { replaceUrl: true });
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
