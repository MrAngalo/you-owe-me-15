import { z } from "zod";
import { RECEIPT_STATUSES } from "./models";

// $9,999,999.99, the most the receipt form accepts for one amount
export const MAX_CENTS = 999_999_999;

export const MAX_ITEMS = 100;
export const MAX_ADJUSTMENTS = 20;

/*
 * A schema's error message is also used by its checks, so each field has one message.
 * Strings are trimmed, so a name of only spaces counts as empty
 */
/*
 * The id of a row the receipt already has. A row without one is new. An id the receipt does not
 * have is a new row too, it only ever picks which of the receipt's own rows is kept
 */
const rowId = z.string().optional();

const item = z.object({
    id: rowId,
    description: z
        .string({ error: "Describe every item in 1 to 100 characters" })
        .trim()
        .min(1)
        .max(100),
    priceCents: z
        .number({ error: "Price is too large" })
        .int("Price must be in whole cents")
        .min(-MAX_CENTS)
        .max(MAX_CENTS)
});

// Negative for a discount, so the total is always the plain sum of the lines
const adjustment = z.object({
    id: rowId,
    name: z
        .string({ error: "Name every adjustment in 1 to 100 characters" })
        .trim()
        .min(1)
        .max(100),
    amountCents: z
        .number({ error: "Adjustment is too large" })
        .int("Adjustment must be in whole cents")
        .min(-MAX_CENTS)
        .max(MAX_CENTS)
});

/*
 * POST / and PUT /:id. The status is only used when a receipt is edited, a new receipt is always
 * a draft. Leaving it out keeps the status the receipt has
 */
export const receiptBody = z.object({
    status: z.enum(RECEIPT_STATUSES, { error: "Status is invalid" }).optional(),
    name: z
        .string({ error: "Merchant must be 1 to 100 characters" })
        .trim()
        .min(1)
        .max(100),
    receiptDate: z.iso.date({ error: "Receipt date must be a real date" }),
    items: z
        .array(item, { error: "Items are invalid" })
        .min(1, "Add at least one item")
        .max(MAX_ITEMS, `A receipt can have at most ${MAX_ITEMS} items`),
    adjustments: z
        .array(adjustment, { error: "Adjustments are invalid" })
        .max(
            MAX_ADJUSTMENTS,
            `A receipt can have at most ${MAX_ADJUSTMENTS} adjustments`
        )
});

// A line is fully allocated when what people pay adds up to this many percent
export const WHOLE_LINE = 100;

// The people besides the owner
export const MAX_PEOPLE = 10;

const person = z.object({
    id: rowId,
    name: z
        .string({ error: "Name every person in 1 to 60 characters" })
        .trim()
        .min(1)
        .max(60)
});

const allocation = z.object({
    lineId: z.string({ error: "Allocations are invalid" }),
    // The id one of the people was sent with, or null for the owner
    personId: z.string({ error: "Allocations are invalid" }).nullable(),
    percent: z
        .number({ error: "Shares must be whole percents from 1 to 100" })
        .int("Shares must be whole percents from 1 to 100")
        .min(1, "Shares must be whole percents from 1 to 100")
        .max(WHOLE_LINE, "Shares must be whole percents from 1 to 100")
});

// The owner is shown as You, so no one else can have that name
const OWNER_NAME = "you";

/*
 * PUT /:id/split. Replaces the people and what each of them pays of each line. A line that is not
 * allocated has no rows, and what a line's rows add up to can be at most the whole line
 */
export const splitBody = z
    .object({
        people: z
            .array(person, { error: "People are invalid" })
            .max(
                MAX_PEOPLE,
                `A receipt can have at most ${MAX_PEOPLE} other people`
            ),
        allocations: z
            .array(allocation, { error: "Allocations are invalid" })
            .max((MAX_PEOPLE + 1) * (MAX_ITEMS + MAX_ADJUSTMENTS))
    })
    .superRefine(({ people, allocations }, context) => {
        const reject = (message: string) =>
            context.addIssue({ code: "custom", message });

        const names = new Set([OWNER_NAME]);
        for (const { name } of people) {
            const key = name.toLowerCase();
            if (names.has(key)) {
                reject("Every person needs a different name");
                return;
            }
            names.add(key);
        }

        // A new person has an id of the page's own, which is how their shares name them
        const personIds = new Set<string>();
        for (const { id } of people) {
            if (id !== undefined) {
                if (personIds.has(id)) {
                    reject("People are invalid");
                    return;
                }
                personIds.add(id);
            }
        }

        const given = new Set<string>();
        const perLine = new Map<string, number>();
        for (const { lineId, personId, percent } of allocations) {
            const pair = JSON.stringify([lineId, personId]);
            if (
                given.has(pair) ||
                (personId !== null && !personIds.has(personId))
            ) {
                reject("Allocations are invalid");
                return;
            }
            given.add(pair);
            const total = (perLine.get(lineId) ?? 0) + percent;
            if (total > WHOLE_LINE) {
                reject("A line cannot be allocated for more than 100%");
                return;
            }
            perLine.set(lineId, total);
        }
    });

/*
 * PUT /:id/paid. The ids of the people who are paid. Everyone else on the receipt is not, and an
 * id the receipt does not have is ignored
 */
export const paidBody = z.object({
    paid: z
        .array(z.string({ error: "Paid people are invalid" }), {
            error: "Paid people are invalid"
        })
        .max(
            MAX_PEOPLE,
            `A receipt can have at most ${MAX_PEOPLE} other people`
        )
});
