import { z } from "zod";
import { MAX_CENTS, MAX_ITEMS } from "./schemas";

// What the receipt form needs to fill itself in. Money is in integer cents
export interface ScannedReceipt {
    // Null when the receipt does not show one
    merchant: string | null;
    // YYYY-MM-DD, or null when the receipt shows no usable date
    date: string | null;
    items: { description: string; priceCents: number }[];
    // Tax, tip and discounts, a discount is negative
    adjustments: { name: string; amountCents: number }[];
    // The total printed on the receipt, null when it was not read. The form compares it to its own
    totalCents: number | null;
}

export interface ReceiptScanner {
    // Rejects with a ScanError when the receipt cannot be read. Aborting the signal stops the read
    scan(image: Buffer, signal?: AbortSignal): Promise<ScannedReceipt>;
}

/*
 * Unavailable: the model could not be reached or failed
 * Unreadable: the model answered, but no items came out of the answer
 */
export class ScanError extends Error {
    constructor(
        message: string,
        readonly kind: "unavailable" | "unreadable"
    ) {
        super(message);
    }
}

const DEFAULT_OLLAMA_URL = "http://localhost:11434";
const DEFAULT_OLLAMA_MODEL = "qwen3-vl:2b-instruct";

// A long grocery receipt takes about a minute on a small GPU, a slow CPU takes longer
const SCAN_TIMEOUT_MS = 180_000;

const MAX_DESCRIPTION_LENGTH = 100;

const PROMPT =
    "Extract the purchased line items from this receipt as JSON. " +
    "Only include products or services that were bought: exclude the store name, address, phone number, receipt number, cashier, date, and payment lines. " +
    'For each item, name is the item name as printed, without the leading quantity and without unit-price text such as "(3 @16.00)". ' +
    "quantity is the number of units bought. total_price is the line total printed for that line, not the unit price. " +
    "If a discount, coupon or complimentary line reduces the price, include it as its own item with a negative total_price " +
    "(the minus can be printed after the amount). " +
    "Also give merchant (the store or restaurant name), date as YYYY-MM-DD, subtotal, tax (the sum of all tax lines), " +
    "tip or gratuity if one is printed, and the final total exactly as printed.";

// Ollama makes the answer follow this shape
const RESPONSE_FORMAT = {
    type: "object",
    properties: {
        merchant: { type: "string" },
        date: { type: "string" },
        items: {
            type: "array",
            items: {
                type: "object",
                properties: {
                    name: { type: "string" },
                    quantity: { type: "number" },
                    total_price: { type: "number" }
                },
                required: ["name", "quantity", "total_price"]
            }
        },
        subtotal: { type: "number" },
        tax: { type: "number" },
        tip: { type: "number" },
        total: { type: "number" }
    },
    required: ["items", "total"]
};

// The model also gives a subtotal, which only helps it read the receipt. The total checks the tip
const modelAnswer = z.object({
    merchant: z.string().nullish(),
    date: z.string().nullish(),
    items: z.array(
        z.object({
            name: z.string(),
            quantity: z.number().nullish(),
            total_price: z.number()
        })
    ),
    tax: z.number().nullish(),
    tip: z.number().nullish(),
    total: z.number().nullish()
});

/*
 * The model sometimes lists these lines of the receipt as items. The whole name has to be one of
 * them, optionally with a rate after it: "Tip 18%", "CA Tax 0.08". A tax line may have up to two
 * words before "tax", such as the state or the kind of tax. "Tax-free snacks" is an item
 */
const TAX_LINE = /^\s*([a-z]+\s+){0,2}tax(\s*\(?[\d.]+\s*%?\)?)?\s*:?\s*$/i;
const TIP_LINE = /^\s*(tip|gratuity)(\s*\(?[\d.]+\s*%?\)?)?\s*:?\s*$/i;
const SUMMARY_LINE =
    /^\s*(sub[\s-]*total|total|balance due|amount due)(\s*\(?[\d.]+\s*%?\)?)?\s*:?\s*$/i;

const MONTHS = [
    "jan",
    "feb",
    "mar",
    "apr",
    "may",
    "jun",
    "jul",
    "aug",
    "sep",
    "oct",
    "nov",
    "dec"
];

// A date as YYYY-MM-DD, or null when it is not a real date
function isoDate(year: number, month: number, day: number): string | null {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day
    ) {
        return null;
    }
    return date.toISOString().slice(0, 10);
}

/*
 * The model does not always give the date as YYYY-MM-DD, though it is asked to. Reads the ways
 * US receipts print a date: 2018-07-01, 7/1/2018, 7/1/18, 13-Jul-2018 and Jul 13, 2018.
 * Anything else is null, and the form keeps its own date
 */
function parseReceiptDate(text: string | null | undefined): string | null {
    const value = (text ?? "").trim();

    let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
    if (match) {
        return isoDate(+match[1], +match[2], +match[3]);
    }
    // Month first, as US receipts write it
    match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/.exec(value);
    if (match) {
        const year = match[3].length === 2 ? 2000 + +match[3] : +match[3];
        return isoDate(year, +match[1], +match[2]);
    }
    match = /^(\d{1,2})[\s-]+([a-z]{3})[a-z]*[\s-]+(\d{4})$/i.exec(value);
    if (match) {
        const month = MONTHS.indexOf(match[2].toLowerCase()) + 1;
        return month ? isoDate(+match[3], month, +match[1]) : null;
    }
    match = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/i.exec(value);
    if (match) {
        const month = MONTHS.indexOf(match[1].toLowerCase()) + 1;
        return month ? isoDate(+match[3], month, +match[2]) : null;
    }
    return null;
}

function toCents(dollars: number): number {
    return Math.round(dollars * 100);
}

function isUsableCents(cents: number): boolean {
    return Number.isFinite(cents) && Math.abs(cents) <= MAX_CENTS;
}

// The amount, or zero when it is too large for the form
function usableOrZero(cents: number): number {
    return isUsableCents(cents) ? cents : 0;
}

// One line of text, within what an item description or a merchant allows
function cleanText(text: string | null | undefined, max: number): string {
    return (text ?? "").replace(/\s+/g, " ").trim().slice(0, max).trim();
}

/*
 * Turns what the model answered into what the receipt form takes. Throws a ScanError when no
 * items can be taken from it
 */
export function normalizeScan(answer: unknown): ScannedReceipt {
    const parsed = modelAnswer.safeParse(answer);
    if (!parsed.success) {
        throw new ScanError(
            "The model answered in an unexpected shape",
            "unreadable"
        );
    }
    const { merchant, date, items: lines, tax, tip, total } = parsed.data;

    const items: ScannedReceipt["items"] = [];
    let discountCents = 0;
    // Tax and tip lines the model listed as items, for when it gives no tax or tip of its own
    let taxFromLinesCents = 0;
    let tipFromLinesCents = 0;
    for (const line of lines) {
        const cents = toCents(line.total_price);
        if (TAX_LINE.test(line.name)) {
            if (cents > 0 && isUsableCents(cents)) {
                taxFromLinesCents += cents;
            }
            continue;
        }
        if (TIP_LINE.test(line.name)) {
            if (cents > 0 && isUsableCents(cents)) {
                tipFromLinesCents += cents;
            }
            continue;
        }
        if (!isUsableCents(cents) || SUMMARY_LINE.test(line.name)) {
            continue;
        }
        // A discount is an adjustment on the form, so it is not an item
        if (cents < 0) {
            discountCents += cents;
            continue;
        }
        const quantity = line.quantity ?? 1;
        // Shows how many were bought, when the price is for more than one
        const suffix =
            Number.isInteger(quantity) && quantity > 1 ? ` x${quantity}` : "";
        const name =
            cleanText(line.name, MAX_DESCRIPTION_LENGTH - suffix.length) ||
            "Item";
        items.push({ description: name + suffix, priceCents: cents });
    }

    if (items.length === 0) {
        throw new ScanError(
            "No items could be read from the receipt",
            "unreadable"
        );
    }

    // What does not fit in the form is left out, and the printed total then shows the gap
    const kept = items.slice(0, MAX_ITEMS);

    /*
     * The receipt form takes a tax or a tip as a charge, never as a credit. An amount too large
     * for the form is left out everywhere, so the tip check below sees what the form will have
     */
    const reportedTaxCents = usableOrZero(Math.max(toCents(tax ?? 0), 0));
    const taxCents =
        reportedTaxCents > 0
            ? reportedTaxCents
            : usableOrZero(taxFromLinesCents);
    const discount = usableOrZero(discountCents);

    const adjustments: ScannedReceipt["adjustments"] = [];
    if (taxCents > 0) {
        adjustments.push({ name: "Tax", amountCents: taxCents });
    }
    if (discount < 0) {
        adjustments.push({ name: "Discount", amountCents: discount });
    }

    /*
     * Receipts also print tips that were only suggested, and the model reads those as the tip.
     * A tip is kept only when it brings the items to the printed total
     */
    const totalCents = total != null ? toCents(total) : null;
    const reportedTipCents = usableOrZero(Math.max(toCents(tip ?? 0), 0));
    if (totalCents !== null) {
        const withoutTip =
            kept.reduce((sum, item) => sum + item.priceCents, 0) +
            discount +
            taxCents;
        // A suggested reported tip must not hide a gratuity line that matches the total.
        const tipCents = [
            reportedTipCents,
            usableOrZero(tipFromLinesCents)
        ].find(
            (candidate) =>
                candidate > 0 &&
                Math.abs(withoutTip + candidate - totalCents) <= 1
        );
        if (tipCents !== undefined) {
            adjustments.push({ name: "Tip", amountCents: tipCents });
        }
    }

    return {
        merchant: cleanText(merchant, 100) || null,
        date: parseReceiptDate(date),
        items: kept,
        adjustments,
        totalCents:
            totalCents !== null && isUsableCents(totalCents) ? totalCents : null
    };
}

// Reads receipts with a vision model running in Ollama
export function createReceiptScanner(): ReceiptScanner {
    const url = process.env.OLLAMA_URL || DEFAULT_OLLAMA_URL;
    const model = process.env.OLLAMA_MODEL || DEFAULT_OLLAMA_MODEL;

    return {
        async scan(image, signal) {
            // Default is no limit, too long to wait for a model that is stuck
            const timeout = AbortSignal.timeout(SCAN_TIMEOUT_MS);
            let response: Response;
            try {
                response = await fetch(`${url}/api/chat`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        model,
                        stream: false,
                        // The same answer for the same image
                        options: {
                            temperature: 0,
                            num_ctx: 8192,
                            // Stops a model that never finishes the list
                            num_predict: 4096
                        },
                        // Skips the reasoning that some models spend their whole answer on
                        think: false,
                        format: RESPONSE_FORMAT,
                        messages: [
                            {
                                role: "user",
                                content: PROMPT,
                                images: [image.toString("base64")]
                            }
                        ]
                    }),
                    signal: signal
                        ? AbortSignal.any([timeout, signal])
                        : timeout
                });
            } catch (error) {
                throw new ScanError(
                    `Ollama could not be reached at ${url}: ${error}`,
                    "unavailable"
                );
            }
            if (!response.ok) {
                throw new ScanError(
                    `Ollama answered ${response.status}: ${await response.text()}`,
                    "unavailable"
                );
            }

            const body = (await response.json()) as {
                message?: { content?: string };
            };
            let answer: unknown;
            try {
                answer = JSON.parse(body.message?.content ?? "");
            } catch {
                // The answer was cut off, or the model did not follow the format
                throw new ScanError(
                    "The model did not answer with JSON",
                    "unreadable"
                );
            }
            return normalizeScan(answer);
        }
    };
}
