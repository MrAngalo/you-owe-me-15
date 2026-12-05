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
const item = z.object({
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
