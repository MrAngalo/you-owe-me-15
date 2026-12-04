export interface ScannedItem {
    description: string;
    priceCents: number;
}

export interface ScannedReceipt {
    items: ScannedItem[];
    taxCents: number;
    tipCents: number;
    // Zero or negative
    discountCents: number;
    // Set when the items do not add up to the subtotal printed on the receipt
    mismatch: { subtotalCents: number; itemsCents: number } | null;
}

const MAX_DESCRIPTION = 100;

// The last number on a line, like 3.99, $3.99, 1.250,00, 25,000, 91000, 3.99- or 3.99 F, where O, I, l and S count as the digits the reader mistakes them for
const TAIL =
    /(?<![0-9OoIl|S])(-)?\s*\$?\s*([0-9OoIl|S][0-9OoIl|S.,]*)\s*(-)?\s*[A-Za-z]?\s*$/;

// Groups of three digits after a separator are thousands, and two digits after the last separator are cents
const NUMBER = /^(\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,](\d{2}))?$/;

// Same as the form accepts: seven digits before the cents
const MAX_WHOLE_DIGITS = 7;

// Reads the digits the reader got wrong, then splits the number into whole and cents; null when it is not an amount
function toCents(match: RegExpExecArray): number | null {
    const text = match[2]
        .replace(/[Oo]/g, '0')
        .replace(/[Il|]/g, '1')
        .replace(/S/g, '5')
        .replace(/[.,]+$/, '');
    const parts = NUMBER.exec(text);
    if (!parts) {
        return null;
    }
    const whole = parts[1].replace(/[.,]/g, '');
    if (whole.length > MAX_WHOLE_DIGITS) {
        return null;
    }
    const cents = Number(whole) * 100 + Number(parts[2] ?? 0);
    return match[1] || match[3] ? -cents : cents;
}

// Words are matched in capitals, with the same lookalikes put back (T0TAL is TOTAL)
function keyOf(label: string): string {
    return label
        .toUpperCase()
        .replace(/0/g, 'O')
        .replace(/[1|]/g, 'I')
        .replace(/5/g, 'S');
}

const SUBTOTAL = /\bSUB[\s-]*TOTAL\b/;
const TAX = /\bTAX(?![A-Z])/;
const TIP = /\b(?:TIP|GRATUITY)\b/;
// Where the receipt stops listing what was bought and starts showing how it was paid; GRANDTOTAL has no word break before TOTAL
const TOTAL =
    /TOTAL\b|\b(?:BALANCE|CASH|CHANGE|VISA|MASTERCARD|AMEX|DEBIT|CREDIT|TENDER|PAID|DUE)\b/;
const DISCOUNT = /DISCOUNT|COUPON|SAVINGS|\bYOU SAVE/;

// The reader leaves a gap around the separator in 3 . 99
const SPACED_SEPARATOR = /(?<=[0-9OoIl|S])\s*([.,])\s*(?=[0-9OoIl|S])/g;
// A currency written before the amount, like Rp. 25.000, is not part of the name
const CURRENCY = /\s*(?:Rp\.?|RM|IDR|USD|EUR|[$€£¥])$/i;
// A quantity column between the name and the price, like Hot Dog   2   38,000
const QUANTITY = /\s+\d{1,2}$/;
// What is left of a line that only has a quantity and the price, like 1 x 17,000 or 2 @ 1.50
const MULTIPLIER = /^\d+(?:[.,]\d+)?\s*[x×@*]/i;
const WORD = /[A-Za-z]{2}/;

// The name of an item, from what is printed before its price
function nameOf(label: string): string {
    return label
        .replace(CURRENCY, '')
        .replace(QUANTITY, '')
        .replace(/^\d{4,}\s+/, '')
        .replace(/[\s.:*#-]+$/, '');
}

// Cuts a long name at a word, so it fits what the form accepts
function fit(text: string): string {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean.length <= MAX_DESCRIPTION || clean[MAX_DESCRIPTION] === ' ') {
        return clean.slice(0, MAX_DESCRIPTION).trimEnd();
    }
    const cut = clean.slice(0, MAX_DESCRIPTION);
    const space = cut.lastIndexOf(' ');
    return (space > 0 ? cut.slice(0, space) : cut).trimEnd();
}

// Sorts the lines of a receipt into items, tax, tip and discount; a line only counts when it ends with an amount
export function parseReceiptLines(lines: string[]): ScannedReceipt {
    const items: ScannedItem[] = [];
    let taxCents = 0;
    let tipCents = 0;
    let discountCents = 0;
    let subtotalCents: number | null = null;
    // Items come first; the lines after the subtotal only adjust it
    let listing = true;
    // The last text line without a price, which may be the name of the quantity line below it
    let previous = '';

    for (const line of lines) {
        const text = line.trim().replace(SPACED_SEPARATOR, '$1');
        const match = TAIL.exec(text);
        const cents = match && /\d/.test(match[0]) ? toCents(match) : null;
        if (!match || cents === null) {
            if (WORD.test(text)) {
                previous = text;
            }
            continue;
        }
        const above = previous;
        previous = '';
        const label = text.slice(0, match.index).trim();
        const key = keyOf(label);

        if (SUBTOTAL.test(key)) {
            subtotalCents ??= Math.abs(cents);
            listing = false;
        } else if (TAX.test(key)) {
            taxCents += Math.abs(cents);
        } else if (TIP.test(key)) {
            tipCents += Math.abs(cents);
        } else if (TOTAL.test(key)) {
            // Whatever is printed below the total is a summary, not part of the receipt
            break;
        } else if (DISCOUNT.test(key) || cents < 0) {
            discountCents -= Math.abs(cents);
        } else if (listing) {
            let name = nameOf(label);
            // The name is on the line above a quantity line like 1 x 17,000
            if (!WORD.test(name) && MULTIPLIER.test(label)) {
                name = nameOf(above);
            }
            // Needs a word, so dates and other numbers on their own are left out
            if (WORD.test(name)) {
                items.push({ description: fit(name), priceCents: cents });
            }
        }
    }

    const itemsCents = items.reduce((sum, item) => sum + item.priceCents, 0);
    const matches =
        subtotalCents === null ||
        subtotalCents === itemsCents ||
        subtotalCents === itemsCents + discountCents;
    return {
        items,
        taxCents,
        tipCents,
        discountCents,
        mismatch:
            matches || items.length === 0
                ? null
                : { subtotalCents: subtotalCents ?? 0, itemsCents }
    };
}
