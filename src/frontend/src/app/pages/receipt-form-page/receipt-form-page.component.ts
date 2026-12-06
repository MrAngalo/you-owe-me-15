import { CurrencyPipe, formatDate } from '@angular/common';
import { HttpErrorResponse, HttpStatusCode } from '@angular/common/http';
import {
    Component,
    ElementRef,
    HostListener,
    Injector,
    OnDestroy,
    afterNextRender,
    computed,
    inject,
    signal,
    viewChild
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import {
    AbstractControl,
    FormControl,
    NonNullableFormBuilder,
    ReactiveFormsModule,
    ValidationErrors,
    ValidatorFn,
    Validators
} from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subject, firstValueFrom, map, takeUntil, timer } from 'rxjs';
import { ConfirmService } from '../../shared/confirm.service';
import { IconComponent } from '../../shared/icon/icon.component';
import { ImagePickerComponent } from '../../shared/image-picker/image-picker.component';
import { toScanImage } from '../../shared/image-picker/scan-image';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import {
    MIN_SAVE_MS,
    RECEIPT_STATUSES,
    ReceiptService,
    ReceiptStatus,
    STATUS_LABELS
} from '../../shared/receipt.service';
import {
    DATE_PATTERN,
    MONEY_PATTERN,
    NOT_BLANK_PATTERN
} from '../../shared/validation';

const MAX_ITEMS = 100;
const MAX_ADJUSTMENTS = 20;
// A validator that passes when the trimmed text matches, so an empty value fails the patterns that need a character
function matches(pattern: RegExp): ValidatorFn {
    return (control: AbstractControl): ValidationErrors | null =>
        pattern.test(String(control.value).trim()) ? null : { pattern: true };
}

function today(): string {
    return formatDate(new Date(), 'yyyy-MM-dd', 'en-US');
}

// Plain decimal amounts in cents; blank means zero, invalid amounts return NaN
function parseCents(text: string): number {
    const value = text.trim();
    if (!MONEY_PATTERN.test(value)) {
        return NaN;
    }
    return Math.round(Number(value) * 100);
}

function receiptTotal(value: {
    items: { price: string }[];
    adjustments: { amount: string }[];
}): number {
    const adjustments = value.adjustments.reduce((sum, row) => {
        const amount = parseCents(row.amount);
        if (!Number.isFinite(amount)) {
            return sum;
        }
        return sum + amount;
    }, 0);
    const items = value.items.reduce((sum, row) => {
        const price = parseCents(row.price);
        return Number.isFinite(price) ? sum + price : sum;
    }, 0);
    return items + adjustments;
}

// The values of the form as one text. The photo is only told apart by being there
function snapshot(value: { image: unknown }): string {
    return JSON.stringify({ ...value, image: value.image !== null });
}

/*
 * Where the scan is. Done keeps how many items it filled in, and the total printed on the receipt
 * (null when it could not be read). Failed keeps what to tell the person
 */
type ScanState =
    | { status: 'idle' }
    | { status: 'scanning' }
    | { status: 'done'; count: number; printedCents: number | null }
    | { status: 'failed'; message: string };

// What fills the form in, whether it was read from a photo or saved with the receipt. Money is in integer cents
interface FormFill {
    merchant: string | null;
    // YYYY-MM-DD
    date: string | null;
    // A saved row has the id the receipt gave it
    items: { id?: string; description: string; priceCents: number }[];
    adjustments: { id?: string; name: string; amountCents: number }[];
}

@Component({
    selector: 'app-receipt-form-page',
    imports: [
        ReactiveFormsModule,
        CurrencyPipe,
        IconComponent,
        ImagePickerComponent,
        PageHeaderComponent
    ],
    templateUrl: './receipt-form-page.component.html',
    styleUrl: './receipt-form-page.component.scss'
})
export class ReceiptFormPageComponent implements OnDestroy {
    private readonly receipts = inject(ReceiptService);
    private readonly router = inject(Router);
    private readonly confirmation = inject(ConfirmService);
    private readonly route = inject(ActivatedRoute);
    // The edit route reuses this page, it fills the form in with the saved receipt
    protected readonly editing = this.route.snapshot.data['mode'] === 'edit';
    private readonly injector = inject(Injector);
    // Ends the requests still running when the page is left
    private readonly destroyed = new Subject<void>();
    private hasLeft = false;
    // Set when the page sends itself away, which is not leaving with changes that were lost
    private discarding = false;
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
    private readonly fb = inject(NonNullableFormBuilder);

    protected readonly MAX_ITEMS = MAX_ITEMS;
    protected readonly MAX_ADJUSTMENTS = MAX_ADJUSTMENTS;
    protected readonly statuses = RECEIPT_STATUSES;
    protected readonly statusLabels = STATUS_LABELS;

    // The date the form starts with, read again when the form is cleared. Declared before the form
    private defaultDate = today();

    // Presets keep their names; every amount accepts either sign
    protected readonly form = this.fb.group(
        {
            // The photo of a new receipt, kept for good. An edit leaves it alone, so it is locked there
            image: this.fb.control<ImageBitmap | null>(
                null,
                Validators.required
            ),
            name: ['', [matches(NOT_BLANK_PATTERN), Validators.maxLength(100)]],
            date: [this.defaultDate, matches(DATE_PATTERN)],
            // A new receipt is a draft and the control stays locked, only an edit can change it
            status: this.fb.control<ReceiptStatus>('draft'),
            items: this.fb.array([this.newItem()], Validators.required),
            adjustments: this.fb.array([
                this.newAdjustment('Tax', { fixed: true }),
                this.newAdjustment('Tip', { fixed: true }),
                this.newAdjustment('Discount', { fixed: true })
            ])
        },
        {
            validators: (control: AbstractControl): ValidationErrors | null =>
                receiptTotal(control.getRawValue()) < 0
                    ? { negativeTotal: true }
                    : null
        }
    );

    // Errors stay hidden until the first save
    protected readonly submitted = signal(false);
    protected readonly busy = signal(false);
    // What went wrong when saving or deleting, shown above the form
    protected readonly problem = signal<string | null>(null);

    // Money is kept in cents, so the totals never drift
    private readonly value = toSignal(
        this.form.valueChanges.pipe(map(() => this.form.getRawValue())),
        { initialValue: this.form.getRawValue() }
    );
    protected readonly total = computed(() => receiptTotal(this.value()));

    // The picked image, which the scan reads
    protected readonly image = computed(() => this.value().image);
    // A picked photo is still being read, so saving now would leave it out
    protected readonly imageLoading = signal(false);
    protected readonly scanState = signal<ScanState>({ status: 'idle' });
    protected readonly scanning = computed(
        () => this.scanState().status === 'scanning'
    );
    /*
     * Set while what the scan filled in does not add up to the total printed on the receipt. It
     * follows the form, so it goes away once the person fixes the items
     */
    protected readonly scanMismatch = computed(() => {
        const state = this.scanState();
        if (state.status !== 'done' || state.printedCents === null) {
            return null;
        }
        const form = this.total();
        return Math.abs(form - state.printedCents) > 1
            ? { printed: state.printedCents, form }
            : null;
    });

    /*
     * The scan only runs on a form with nothing typed in it, so it never replaces anything. The
     * date always has a value, so it counts as typed in when it is not the one the form started
     * with. Tax, tip and discount are looked at by amount, and a row the person added by its name
     */
    protected readonly isBlank = computed(() => {
        const { name, date, items, adjustments } = this.value();
        return (
            date === this.defaultDate &&
            !name.trim() &&
            items.every(
                (row) => !row.description.trim() && !row.price.trim()
            ) &&
            adjustments.every(
                (row) => !row.amount.trim() && (row.fixed || !row.name.trim())
            )
        );
    });
    /*
     * The saved receipt is still being read, on the edit page. The form stays locked until it is
     * filled in, as saving a form that was never filled in would replace the receipt with nothing
     */
    protected readonly loading = signal(this.editing);
    // Where the photo kept with the receipt is served. Only shown, a saved photo is never changed
    protected readonly savedImageUrl = signal<string | null>(null);
    protected readonly locked = computed(
        () => this.scanning() || this.busy() || this.loading()
    );
    // What the form held when it was opened, or the saved receipt was loaded or last saved
    private readonly savedValue = signal('');
    protected readonly canScan = computed(
        () => this.image() !== null && this.isBlank() && !this.locked()
    );

    private readonly addItemButton =
        viewChild.required<ElementRef<HTMLButtonElement>>('addItemButton');

    constructor() {
        if (this.editing) {
            this.form.controls.image.disable();
            void this.load();
        } else {
            this.form.controls.status.disable();
            this.savedValue.set(snapshot(this.form.getRawValue()));
        }

        // A different image has nothing to do with what the last one gave
        this.form.controls.image.valueChanges
            .pipe(takeUntil(this.destroyed))
            .subscribe(() => {
                // A scan that is still running keeps the form locked until it ends, then drops its result
                if (!this.scanning()) {
                    this.scanState.set({ status: 'idle' });
                }
            });
    }

    // Reads the saved receipt and its photo, then fills the form in with them
    private async load(): Promise<void> {
        const id = this.route.snapshot.paramMap.get('id')!;
        try {
            const receipt = await firstValueFrom(
                this.receipts.get(id).pipe(takeUntil(this.destroyed)),
                { defaultValue: undefined }
            );
            // The interceptor completes without a value on 401. Leave its sign-in navigation alone.
            if (!receipt || this.hasLeft) {
                return;
            }
            this.fill({
                merchant: receipt.name,
                date: receipt.receiptDate,
                items: receipt.items,
                adjustments: receipt.adjustments
            });
            this.form.controls.status.setValue(receipt.status);
            if (receipt.hasImage) {
                this.savedImageUrl.set(`/api/receipts/${id}/image`);
            }
            this.savedValue.set(snapshot(this.form.getRawValue()));
            this.loading.set(false);
        } catch {
            if (this.hasLeft) {
                return;
            }
            // A receipt that is gone or cannot be read has nothing to edit.
            this.discarding = true;
            this.router.navigateByUrl('/dashboard', { replaceUrl: true });
        }
    }

    // Used by the route guard, which asks before the page is left with changes
    hasUnsavedChanges(): boolean {
        return (
            !this.discarding &&
            !this.loading() &&
            snapshot(this.value()) !== this.savedValue()
        );
    }

    // Closing the tab or reloading asks too, in the words of the browser
    @HostListener('window:beforeunload', ['$event'])
    protected warnBeforeUnload(event: BeforeUnloadEvent): void {
        if (this.hasUnsavedChanges()) {
            event.preventDefault();
        }
    }

    ngOnDestroy(): void {
        this.hasLeft = true;
        // Cancels active requests; hasLeft also covers work still awaiting image encoding.
        this.destroyed.next();
        this.destroyed.complete();
    }

    private newItem() {
        return this.fb.group({
            // The id of the saved row, null until the row is saved
            id: this.fb.control<string | null>(null),
            description: [
                '',
                [matches(NOT_BLANK_PATTERN), Validators.maxLength(100)]
            ],
            price: ['', matches(MONEY_PATTERN)]
        });
    }

    private newAdjustment(name: string, { fixed = false } = {}) {
        return this.fb.group({
            id: this.fb.control<string | null>(null),
            name: [
                name,
                [matches(NOT_BLANK_PATTERN), Validators.maxLength(100)]
            ],
            amount: ['', matches(MONEY_PATTERN)],
            fixed: [fixed]
        });
    }

    // ---------- Rows ----------

    protected addItem(): void {
        if (this.locked() || this.hasLeft) {
            return;
        }
        this.form.controls.items.push(this.newItem());
        this.focusLastRow('.item-row');
    }

    protected addAdjustment(): void {
        if (this.locked() || this.hasLeft) {
            return;
        }
        this.form.controls.adjustments.push(this.newAdjustment(''));
        this.focusLastRow('.adj-row');
    }

    protected removeItem(index: number): void {
        if (this.locked() || this.hasLeft) {
            return;
        }
        this.form.controls.items.removeAt(index);
    }

    protected removeAdjustment(index: number): void {
        if (this.locked() || this.hasLeft) {
            return;
        }
        this.form.controls.adjustments.removeAt(index);
    }

    // Puts the cursor in the first field of the row that was just added
    private focusLastRow(selector: string): void {
        afterNextRender(
            () =>
                [...this.host.nativeElement.querySelectorAll(selector)]
                    .at(-1)
                    ?.querySelector('input')
                    ?.focus(),
            { injector: this.injector }
        );
    }

    // Amounts settle to two decimals when the person leaves the field
    protected formatMoney(control: FormControl<string>): void {
        if (this.locked() || this.hasLeft || !control.value.trim()) {
            return;
        }
        const cents = parseCents(control.value);
        if (!Number.isFinite(cents)) {
            return;
        }
        const text = (cents / 100).toFixed(2);
        if (text !== control.value) {
            control.setValue(text);
        }
    }

    // ---------- Scan ----------

    protected async scan(): Promise<void> {
        const image = this.image();
        if (this.hasLeft || !image || !this.canScan()) {
            return;
        }
        this.scanState.set({ status: 'scanning' });
        try {
            const encoded = await toScanImage(image);
            // Destruction may happen before takeUntil subscribes, while encoding is still pending.
            if (this.hasLeft) {
                return;
            }
            if (this.image() !== image) {
                this.scanState.set({ status: 'idle' });
                return;
            }
            const scanned = await firstValueFrom(
                this.receipts.scan(encoded).pipe(takeUntil(this.destroyed))
            );
            if (this.hasLeft) {
                return;
            }
            // The image was replaced while it was being read, so the result is not for it
            if (this.image() !== image) {
                this.scanState.set({ status: 'idle' });
                return;
            }
            this.fill({
                merchant: scanned.merchant,
                date: scanned.date,
                items: scanned.items,
                adjustments: scanned.adjustments
            });
            this.scanState.set({
                status: 'done',
                count: scanned.items.length,
                printedCents: scanned.totalCents
            });
        } catch (error) {
            if (this.hasLeft) {
                return;
            }
            // Replacing the image closes the old one, which makes reading it fail
            if (this.image() !== image) {
                this.scanState.set({ status: 'idle' });
                return;
            }
            // A 401 never gets here, the interceptor sends the user to sign in
            this.scanState.set({
                status: 'failed',
                message:
                    error instanceof HttpErrorResponse &&
                    typeof error.error?.error === 'string'
                        ? error.error.error
                        : 'Something went wrong reading the receipt. Please try again, or enter the items yourself.'
            });
        }
    }

    // Empties the form, so the receipt can be scanned again
    protected clearForm(): void {
        if (this.locked() || this.hasLeft) {
            return;
        }
        const { items, adjustments } = this.form.controls;
        items.clear();
        items.push(this.newItem());
        // The Tax, Tip and Discount rows stay, the rows the person added go
        for (let i = adjustments.length - 1; i >= 0; i--) {
            if (!adjustments.at(i).controls.fixed.value) {
                adjustments.removeAt(i);
            }
        }
        /*
         * Back to the values the form started with, and to today's date. The page may have been
         * open since yesterday
         */
        this.defaultDate = today();
        // The status and the photo are not typed in, so they stay. The photo is what gets scanned again
        this.form.reset({
            date: this.defaultDate,
            status: this.form.controls.status.value,
            image: this.form.controls.image.value
        });
        this.submitted.set(false);
        this.problem.set(null);
        this.scanState.set({ status: 'idle' });
    }

    // Puts what was read, or what was saved, into the form, which was empty. The items replace the empty row
    private fill(data: FormFill): void {
        const { name, date, items, adjustments } = this.form.controls;
        if (data.merchant) {
            name.setValue(data.merchant);
        }
        if (data.date) {
            date.setValue(data.date);
        }

        items.clear();
        for (const item of data.items) {
            const row = this.newItem();
            row.setValue({
                id: item.id ?? null,
                description: item.description,
                price: (item.priceCents / 100).toFixed(2)
            });
            items.push(row);
        }

        // The form was blank, so empty custom rows go and deleted presets come back
        adjustments.clear();
        const presets = ['Tax', 'Tip', 'Discount'];
        const remaining = [...data.adjustments];
        for (const preset of presets) {
            const row = this.newAdjustment(preset, { fixed: true });
            const index = remaining.findIndex(
                (adjustment) => adjustment.name === preset
            );
            const found = index < 0 ? undefined : remaining.splice(index, 1)[0];
            if (found) {
                row.controls.id.setValue(found.id ?? null);
                row.controls.amount.setValue(
                    (found.amountCents / 100).toFixed(2)
                );
            }
            adjustments.push(row);
        }
        // A saved receipt can hold adjustments the person named themselves
        for (const adjustment of remaining) {
            const row = this.newAdjustment(adjustment.name);
            row.controls.id.setValue(adjustment.id ?? null);
            row.controls.amount.setValue(
                (adjustment.amountCents / 100).toFixed(2)
            );
            adjustments.push(row);
        }
    }

    // ---------- Save ----------

    protected submit(): void {
        this.save().then((id) => {
            // An edit stays on the page, so it can be saved again
            if (id && !this.editing && !this.hasLeft) {
                this.discarding = true;
                this.router.navigate(['/receipts', id, 'split']);
            }
        });
    }

    // Answers the id of the receipt once it was created, or updated on the edit page, and null when it was not saved
    private async save(): Promise<string | null> {
        if (this.locked() || this.imageLoading() || this.hasLeft) {
            return null;
        }
        this.submitted.set(true);
        this.problem.set(null);

        if (this.form.invalid) {
            afterNextRender(
                () => {
                    const target =
                        this.host.nativeElement.querySelector<HTMLElement>(
                            '.invalid'
                        ) ??
                        (this.form.controls.items.hasError('required')
                            ? this.addItemButton().nativeElement
                            : null);
                    target?.focus();
                },
                { injector: this.injector }
            );
            return null;
        }

        const { name, date, status, items, adjustments } =
            this.form.getRawValue();
        this.busy.set(true);

        // The amounts that were left at nothing are not worth keeping
        const kept = adjustments
            .map((row, index) => ({
                index,
                id: row.id ?? undefined,
                name: row.name.trim(),
                amountCents: parseCents(row.amount)
            }))
            .filter((row) => row.amountCents !== 0);
        const receipt = {
            name: name.trim(),
            receiptDate: date,
            items: items.map((item) => ({
                id: item.id ?? undefined,
                description: item.description.trim(),
                priceCents: parseCents(item.price)
            })),
            adjustments: kept.map(({ id, name, amountCents }) => ({
                id,
                name,
                amountCents
            }))
        };
        try {
            if (this.editing) {
                const id = this.route.snapshot.paramMap.get('id')!;
                const [saved] = await Promise.all([
                    firstValueFrom(
                        this.receipts
                            .update(id, { ...receipt, status })
                            .pipe(takeUntil(this.destroyed))
                    ),
                    firstValueFrom(timer(MIN_SAVE_MS))
                ]);
                // The form stays, so the next save sends the ids the rows have now
                const { items: itemRows, adjustments: adjustmentRows } =
                    this.form.controls;
                saved.items.forEach((rowId, index) =>
                    itemRows.at(index).controls.id.setValue(rowId)
                );
                // The rows that were left out are deleted, so they have no id any more
                adjustmentRows.controls.forEach((row) =>
                    row.controls.id.setValue(null)
                );
                saved.adjustments.forEach((rowId, position) =>
                    adjustmentRows
                        .at(kept[position].index)
                        .controls.id.setValue(rowId)
                );
                this.savedValue.set(snapshot(this.form.getRawValue()));
                this.busy.set(false);
                return id;
            } else {
                // The required image control passed validation. Only creation encodes a photo.
                let photo: Blob;
                try {
                    photo = await toScanImage(this.image()!);
                } catch {
                    if (this.hasLeft) {
                        return null;
                    }
                    this.busy.set(false);
                    this.problem.set(
                        'The receipt photo could not be prepared. Please remove it and pick it again.'
                    );
                    return null;
                }
                if (this.hasLeft) {
                    return null;
                }
                const created = await firstValueFrom(
                    this.receipts
                        .create(receipt, photo)
                        .pipe(takeUntil(this.destroyed))
                );
                // Stays busy, so the form is locked until the page navigates away
                return created.id;
            }
        } catch (error) {
            if (this.hasLeft) {
                return null;
            }
            if (
                this.editing &&
                error instanceof HttpErrorResponse &&
                error.status === HttpStatusCode.NotFound
            ) {
                this.discarding = true;
                this.router.navigateByUrl('/dashboard', { replaceUrl: true });
                return null;
            }
            this.busy.set(false);
            // A 401 never gets here, the interceptor sends the user to sign in
            this.problem.set(
                error instanceof HttpErrorResponse &&
                    error.status === HttpStatusCode.BadRequest &&
                    typeof error.error?.error === 'string'
                    ? error.error.error
                    : 'Something went wrong on our end. Please try again later.'
            );
            return null;
        }
    }

    // ---------- Delete ----------

    protected async askDelete(): Promise<void> {
        if (this.locked() || this.hasLeft) {
            return;
        }
        const confirmed = await this.confirmation.confirm({
            title: 'Delete this receipt?',
            message: "This removes the receipt. It can't be undone.",
            cancel: 'Cancel',
            confirm: 'Delete receipt'
        });
        if (confirmed && !this.busy() && !this.hasLeft) {
            await this.deleteReceipt();
        }
    }

    private async deleteReceipt(): Promise<void> {
        this.busy.set(true);
        this.problem.set(null);
        try {
            await firstValueFrom(
                this.receipts
                    .delete(this.route.snapshot.paramMap.get('id')!)
                    .pipe(takeUntil(this.destroyed))
            );
        } catch {
            if (this.hasLeft) {
                return;
            }
            this.busy.set(false);
            // A 401 never gets here, the interceptor sends the user to sign in
            this.problem.set(
                'The receipt could not be deleted. Please try again later.'
            );
            return;
        }
        if (!this.hasLeft) {
            // Stays busy, so the page is locked until it navigates away
            this.discarding = true;
            this.router.navigateByUrl('/dashboard', { replaceUrl: true });
        }
    }
}
