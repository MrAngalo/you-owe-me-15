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

// Money as typed ("12", "$12.5", ".50") in cents, or NaN when it is not an amount
function parseCents(text: string): number {
    const value = text.trim();
    if (!MONEY_PATTERN.test(value)) {
        return NaN;
    }
    const [dollars, fraction = ''] = value.replace('$', '').split('.');
    return Number(dollars || '0') * 100 + Number(fraction.padEnd(2, '0'));
}

function receiptTotal(value: {
    items: { price: string }[];
    adjustments: { amount: string; subtracts: boolean }[];
}): number {
    const adjustments = value.adjustments.reduce((sum, row) => {
        const amount = parseCents(row.amount);
        if (!Number.isFinite(amount)) {
            return sum;
        }
        return sum + (row.subtracts ? -amount : amount);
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

    /*
     * Tax, tip and discount are there to fill in. "fixed" rows keep their name, and "subtracts"
     * rows are taken off the total. Both are kept in the row so removing another row cannot mix them up
     */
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
                this.newAdjustment('Discount', { fixed: true, subtracts: true })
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

    private newAdjustment(
        name: string,
        { fixed = false, subtracts = false } = {}
    ) {
        return this.fb.group({
            name: [
                name,
                [matches(NOT_BLANK_PATTERN), Validators.maxLength(100)]
            ],
            amount: [fixed ? '0.00' : '', matches(MONEY_PATTERN)],
            fixed: [fixed],
            subtracts: [subtracts]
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
                            amountCents:
                                parseCents(row.amount) *
                                (row.subtracts ? -1 : 1)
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
