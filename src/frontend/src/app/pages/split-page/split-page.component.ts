import { CurrencyPipe, formatDate } from '@angular/common';
import { HttpErrorResponse, HttpStatusCode } from '@angular/common/http';
import {
    Component,
    DestroyRef,
    ElementRef,
    HostListener,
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
import { ConfirmService } from '../../shared/confirm.service';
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
    // Only for this page, the saved id is apart as a new person has none yet
    id: number;
    name: string;
    color: string;
    // The id the receipt has for the person, null until they are saved
    savedId: string | null;
}

// The owner is always the first person, and is not saved with the others
const OWNER: Person = {
    id: 0,
    name: 'You',
    color: 'bg-green text-white dark:bg-leaf dark:text-midnight',
    savedId: null
};

interface Allocation {
    lineId: string;
    // The page's own id of the person
    personId: number;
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
        personId: share.personId,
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
    return new Map(parts.map((part) => [part.personId, part.cents * sign]));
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
    private readonly confirmation = inject(ConfirmService);
    private readonly destroyRef = inject(DestroyRef);
    private hasLeft = false;
    // Set when the page sends itself away, which is not leaving with changes that were lost
    private discarding = false;

    protected readonly receiptId =
        inject(ActivatedRoute).snapshot.paramMap.get('id')!;
    // Stays null until the server answers
    protected readonly receipt = signal<ReceiptDetail | null>(null);
    protected readonly statusLabels = STATUS_LABELS;

    protected readonly people = signal<Person[]>([OWNER]);
    // What each person pays of each line. Lines and people with no share have no entry
    protected readonly allocations = signal<Allocation[]>([]);
    protected readonly editingPerson = signal<number | null>(null);
    protected readonly expandedItem = signal<string | null>(null);
    protected readonly maxFriends = MAX_FRIENDS;
    protected readonly presets = [0, 25, 33, 50, 100];

    // What the page held when it was loaded or last saved, to tell if anything changed since
    private readonly savedState = signal('');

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
                id: item.id,
                name: item.description,
                amountCents: item.priceCents
            })),
            ...receipt.adjustments.map((adjustment) => ({
                id: adjustment.id,
                name: adjustment.name,
                amountCents: adjustment.amountCents
            }))
        ];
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
                (share) => share.lineId === item.id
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
                            `${this.people().find((person) => person.id === share.personId)?.name || 'Friend'} ${formatPercent(share.percent)}`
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
                (share) => share.lineId === item.id
            );
            for (const [personId, cents] of payments(
                item.amountCents,
                shares
            )) {
                totals.set(personId, (totals.get(personId) ?? 0) + cents);
            }
        }
        return totals;
    });
    protected readonly allocatedCents = computed(() =>
        [...this.personTotals().values()].reduce((sum, cents) => sum + cents, 0)
    );
    // The people and shares as one text, in a fixed order, so two equal pages give equal texts
    private readonly state = computed(() =>
        JSON.stringify([
            this.people().map(({ id, name }) => [id, name]),
            this.allocations()
                .map(({ lineId, personId, percent }) => [
                    lineId,
                    personId,
                    percent
                ])
                .sort((a, b) => String(a).localeCompare(String(b)))
        ])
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
                            color: this.colors[index % this.colors.length],
                            savedId: person.id ?? null
                        }))
                    ]);
                    this.nextPersonId = split.people.length + 1;
                    const pageIds = new Map(
                        split.people.map((person, index) => [
                            person.id,
                            index + 1
                        ])
                    );
                    this.allocations.set(
                        split.allocations.flatMap((share) => {
                            const personId =
                                share.personId === null
                                    ? OWNER.id
                                    : pageIds.get(share.personId);
                            return personId === undefined
                                ? []
                                : [
                                      {
                                          lineId: share.lineId,
                                          personId,
                                          percent: share.percent
                                      }
                                  ];
                        })
                    );
                    this.savedState.set(this.state());
                    this.receipt.set(receipt);
                },
                // A receipt that is gone or cannot be read has nothing to split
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

    protected addFriend(): void {
        this.nameProblem.set(null);
        const id = this.nextPersonId++;
        this.people.update((people) => [
            ...people,
            {
                id,
                name: '',
                color: this.colors[(id - 1) % this.colors.length],
                savedId: null
            }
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
            void this.removeFriend(id);
        }
    }

    // Asks first when the person has shares, as they go with them
    protected async removeFriend(id: number): Promise<void> {
        const friend = this.people().find((person) => person.id === id);
        if (!friend || id === OWNER.id) {
            return;
        }
        if (
            this.allocations().some((share) => share.personId === id) &&
            !(await this.confirmation.confirm({
                title: `Remove ${friend.name}?`,
                message: 'Their shares of the items are removed too.',
                cancel: 'Cancel',
                confirm: 'Remove'
            }))
        ) {
            return;
        }
        this.people.update((people) =>
            people.filter((person) => person.id !== id)
        );
        this.allocations.update((shares) =>
            shares.filter((share) => share.personId !== id)
        );
        if (this.editingPerson() === id) {
            this.editingPerson.set(null);
        }
    }

    protected toggleItem(id: string): void {
        this.expandedItem.update((current) => (current === id ? null : id));
    }

    // What a person pays of a line, in percent, for the field. Empty when nothing is allocated
    protected percentOf(lineId: string, personId: number): string {
        const share = this.allocations().find(
            (other) => other.lineId === lineId && other.personId === personId
        );
        return share ? String(share.percent) : '';
    }

    /*
     * The field holds a whole percent. It keeps digits only, up to 100, a blank is nothing. The
     * field is rewritten, so what is shown is what is kept
     */
    protected setPercent(
        lineId: string,
        personId: number,
        field: HTMLInputElement
    ): void {
        const percent = Math.min(
            WHOLE_LINE,
            Number(field.value.replace(/\D/g, ''))
        );
        field.value =
            field.value.replace(/\D/g, '') === '' ? '' : String(percent);
        this.allocations.update((shares) => [
            ...shares.filter(
                (share) =>
                    share.lineId !== lineId || share.personId !== personId
            ),
            ...(percent > 0 ? [{ lineId, personId, percent }] : [])
        ]);
    }

    // Fills the field with a preset percent. 0 empties it, which removes the share
    protected applyPreset(
        lineId: string,
        personId: number,
        preset: number,
        field: HTMLInputElement
    ): void {
        field.value = preset > 0 ? String(preset) : '';
        this.setPercent(lineId, personId, field);
    }

    /*
     * Shares what is left of a line out between the people who have no share of it yet, the
     * shares already filled in are kept. The first people get the percents that do not divide
     * evenly, as 33, 33 and 33 would leave 1% unallocated. A line that is full, or has no one left
     * to fill in, is left as it is
     */
    protected splitRemaining(lineId: string): void {
        const shares = this.allocations().filter(
            (share) => share.lineId === lineId
        );
        const left =
            WHOLE_LINE - shares.reduce((sum, share) => sum + share.percent, 0);
        const empty = this.people().filter(
            (person) => !shares.some((share) => share.personId === person.id)
        );
        if (left <= 0 || empty.length === 0) {
            return;
        }
        const each = Math.floor(left / empty.length);
        const extra = left % empty.length;
        this.allocations.update((all) => [
            ...all,
            ...empty
                .map((person, index) => ({
                    lineId,
                    personId: person.id,
                    percent: each + (index < extra ? 1 : 0)
                }))
                .filter((share) => share.percent > 0)
        ]);
    }

    // Takes every share off one line
    protected clearLine(lineId: string): void {
        this.allocations.update((shares) =>
            shares.filter((share) => share.lineId !== lineId)
        );
    }

    private toSplit(others: Person[]): Split {
        // A person who is not saved yet is sent with an id of the page's own, their shares name it
        const sentIds = new Map(
            others.map((person) => [
                person.id,
                person.savedId ?? `new-${person.id}`
            ])
        );
        return {
            people: others.map((person) => ({
                id: sentIds.get(person.id),
                name: person.name
            })),
            allocations: this.allocations().map((share) => ({
                lineId: share.lineId,
                personId:
                    share.personId === OWNER.id
                        ? null
                        : sentIds.get(share.personId)!,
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
        // The page stays editable while it saves, so these are what was sent
        const sentState = this.state();
        const others = this.people().filter((person) => person.id !== OWNER.id);
        try {
            const [saved] = await Promise.all([
                firstValueFrom(
                    this.receipts
                        .saveSplit(this.receiptId, this.toSplit(others))
                        .pipe(takeUntilDestroyed(this.destroyRef))
                ),
                firstValueFrom(timer(MIN_SAVE_MS))
            ]);
            this.savedState.set(sentState);
            // The next save sends the ids the people have now
            this.people.update((people) =>
                people.map((person) => {
                    const sent = others.findIndex(({ id }) => id === person.id);
                    return sent < 0
                        ? person
                        : { ...person, savedId: saved.people[sent] };
                })
            );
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
