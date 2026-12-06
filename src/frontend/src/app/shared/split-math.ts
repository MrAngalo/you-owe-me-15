import { ReceiptDetail } from './receipt.service';

// What a person pays of a line, in whole percents. This much is the whole line
export const WHOLE_LINE = 100;

// The avatar colors, the owner has their own and the friends take turns with the rest
export const OWNER_COLOR =
    'bg-green text-white dark:bg-leaf dark:text-midnight';
export const FRIEND_COLORS = [
    'bg-ocean text-white dark:bg-gold dark:text-midnight',
    'bg-lime text-teal dark:bg-leaf dark:text-midnight',
    'bg-red text-white dark:bg-coral dark:text-midnight',
    'bg-teal text-white dark:bg-frost dark:text-midnight'
];

// One line to allocate, an item or an adjustment
export interface Line {
    id: string;
    name: string;
    amountCents: number;
}

// Items first, then the adjustments. Lines have no quantity in the database
export function linesOf(receipt: ReceiptDetail): Line[] {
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
}

/*
 * What each person pays of a line, in cents. The shares add up to the part of the line that is
 * allocated, rounded to the cent, and the people with the largest remainders pay the extra cents,
 * so a line is never charged more than it costs. A discount is shared the same way
 */
export function payments<Person>(
    cents: number,
    shares: { personId: Person; percent: number }[]
): Map<Person, number> {
    const sign = Math.sign(cents);
    const amount = Math.abs(cents);
    const parts = shares.map((share) => ({
        personId: share.personId,
        cents: Math.floor((amount * share.percent) / WHOLE_LINE),
        remainder: (amount * share.percent) % WHOLE_LINE
    }));
    const allocated = shares.reduce((sum, share) => sum + share.percent, 0);
    let extra =
        Math.floor((amount * allocated + WHOLE_LINE / 2) / WHOLE_LINE) -
        parts.reduce((sum, part) => sum + part.cents, 0);
    for (const part of [...parts].sort((a, b) => b.remainder - a.remainder)) {
        if (extra-- > 0) {
            part.cents++;
        }
    }
    return new Map(parts.map((part) => [part.personId, part.cents * sign]));
}
