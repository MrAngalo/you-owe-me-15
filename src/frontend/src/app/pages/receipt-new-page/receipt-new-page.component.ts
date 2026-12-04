import { CurrencyPipe, formatDate } from '@angular/common';
import { HttpErrorResponse, HttpStatusCode } from '@angular/common/http';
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
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom, map } from 'rxjs';
import { IconComponent } from '../../shared/icon/icon.component';
import { ImagePickerComponent } from '../../shared/image-picker/image-picker.component';
import { ScannedReceipt } from '../../shared/receipt-parser';
import { ReceiptService } from '../../shared/receipt.service';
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

// Plain decimal amounts in cents; blank means zero, invalid amounts return NaN
function parseCents(text: string): number {
    const value = text.trim();
    if (!MONEY_PATTERN.test(value)) {
        return NaN;
    }
    return Math.round(Number(value) * 100);
}

function centsToText(cents: number): string {
    return (cents / 100).toFixed(2);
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

@Component({
    selector: 'app-receipt-new-page',
    imports: [
        ReactiveFormsModule,
        RouterLink,
        CurrencyPipe,
        IconComponent,
        ImagePickerComponent
    ],
    templateUrl: './receipt-new-page.component.html',
    styleUrl: './receipt-new-page.component.scss'
})
export class ReceiptNewPageComponent {
    private readonly receipts = inject(ReceiptService);
    private readonly router = inject(Router);
    private readonly injector = inject(Injector);
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
    private readonly fb = inject(NonNullableFormBuilder);

    protected readonly MAX_ITEMS = MAX_ITEMS;
    protected readonly MAX_ADJUSTMENTS = MAX_ADJUSTMENTS;

    // Presets keep their names; every amount accepts either sign
    protected readonly form = this.fb.group(
        {
            name: ['', [matches(NOT_BLANK_PATTERN), Validators.maxLength(100)]],
            date: [
                formatDate(new Date(), 'yyyy-MM-dd', 'en-US'),
                matches(DATE_PATTERN)
            ],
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
    // What went wrong when saving, shown above the form
    protected readonly problem = signal<string | null>(null);

    // Money is kept in cents, so the totals never drift
    private readonly value = toSignal(
        this.form.valueChanges.pipe(map(() => this.form.getRawValue())),
        { initialValue: this.form.getRawValue() }
    );
    protected readonly total = computed(() => receiptTotal(this.value()));

    private readonly addItemButton =
        viewChild.required<ElementRef<HTMLButtonElement>>('addItemButton');

    private newItem() {
        return this.fb.group({
            description: [
                '',
                [matches(NOT_BLANK_PATTERN), Validators.maxLength(100)]
            ],
            price: ['', matches(MONEY_PATTERN)]
        });
    }

    private newAdjustment(name: string, { fixed = false } = {}) {
        return this.fb.group({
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
        this.form.controls.items.push(this.newItem());
        this.focusLastRow('.item-row');
    }

    protected addAdjustment(): void {
        this.form.controls.adjustments.push(this.newAdjustment(''));
        this.focusLastRow('.adj-row');
    }

    protected removeItem(index: number): void {
        this.form.controls.items.removeAt(index);
    }

    protected removeAdjustment(index: number): void {
        this.form.controls.adjustments.removeAt(index);
    }

    // Adds what was read from the receipt image next to what is already in the form
    protected addScanned(scan: ScannedReceipt): void {
        const { items, adjustments } = this.form.controls;

        // The empty row the form starts with would only be in the way
        for (let i = items.length - 1; i >= 0; i--) {
            const { description, price } = items.at(i).getRawValue();
            if (!description.trim() && !price.trim()) {
                items.removeAt(i);
            }
        }
        for (const item of scan.items.slice(0, MAX_ITEMS - items.length)) {
            const row = this.newItem();
            row.setValue({
                description: item.description,
                price: centsToText(item.priceCents)
            });
            items.push(row);
        }

        // Amounts the person already typed are left alone
        const found = {
            Tax: scan.taxCents,
            Tip: scan.tipCents,
            Discount: scan.discountCents
        };
        for (const row of adjustments.controls) {
            const { name, amount, fixed } = row.getRawValue();
            const cents = fixed ? found[name as keyof typeof found] : 0;
            if (cents && !amount.trim()) {
                row.controls.amount.setValue(centsToText(cents));
            }
        }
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
        if (!control.value.trim()) {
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

    // ---------- Save ----------

    protected submit(): void {
        this.save().then((saved) => {
            if (saved) {
                this.router.navigateByUrl('/dashboard');
            }
        });
    }

    // Answers true when the receipt was created
    private async save(): Promise<boolean> {
        if (this.busy()) {
            return false;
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
            return false;
        }

        const { name, date, items, adjustments } = this.form.getRawValue();
        this.busy.set(true);
        try {
            await firstValueFrom(
                this.receipts.create({
                    name: name.trim(),
                    receiptDate: date,
                    items: items.map((item) => ({
                        description: item.description.trim(),
                        priceCents: parseCents(item.price)
                    })),
                    // The amounts that were left at nothing are not worth keeping
                    adjustments: adjustments
                        .map((row) => ({
                            name: row.name.trim(),
                            amountCents: parseCents(row.amount)
                        }))
                        .filter((row) => row.amountCents !== 0)
                })
            );
        } catch (error) {
            this.busy.set(false);
            // A 401 never gets here, the interceptor sends the user to sign in
            this.problem.set(
                error instanceof HttpErrorResponse &&
                    error.status === HttpStatusCode.BadRequest
                    ? error.error.error
                    : 'Something went wrong on our end. Please try again later.'
            );
            return false;
        }

        this.busy.set(false);
        return true;
    }
}
