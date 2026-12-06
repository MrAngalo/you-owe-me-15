import { payments } from './split-math';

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
