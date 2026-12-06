import { payments, sharesOf } from './split-math';

describe('payments', () => {
    // The cents are shared out to the largest remainders, never more than the allocated part of the line
    it.each([
        // [cents, percents, what each person pays]
        [2, [26, 26, 26], [1, 1, 0]],
        [-100, [50, 25], [-50, -25]],
        [101, [50, 50], [51, 50]]
    ])('shares %i cents by %j as %j', (cents, percents, expected) => {
        const result = payments(
            cents,
            percents.map((percent, index) => ({ personId: index, percent }))
        );

        expect([...result.values()]).toEqual(expected);
    });
});

describe('sharesOf', () => {
    it('never makes a friend pay less than nothing, the owner keeps the discount that is left', () => {
        const lines = [
            { id: 'pie', name: 'Pie', amountCents: 1000 },
            { id: 'coupon', name: 'Coupon', amountCents: -1500 }
        ];

        const { totals, unallocated } = sharesOf(
            lines,
            [
                { lineId: 'pie', personId: 'sam', percent: 100 },
                { lineId: 'coupon', personId: 'sam', percent: 100 }
            ],
            null
        );

        expect(totals.get('sam')).toBe(0);
        expect(totals.get(null)).toBe(-500);
        expect(unallocated).toBe(0);
    });
});
