import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseReceiptLines } from './receipt-parser';

// The images, the answers and the text the reader found in each image
const ROOT = join(process.cwd(), 'test-data', 'us');

// How many receipts must have both their items and their total add up to the answers; raise it when the parser gets better
const MIN_PASSING = 13;

interface Truth {
    lines: { total: number }[];
    total: number | null;
}

function toCents(amount: number): number {
    return Math.round(amount * 100);
}

const ids = existsSync(join(ROOT, 'ocr'))
    ? readdirSync(join(ROOT, 'ocr'))
          .filter((name) => name.endsWith('.txt'))
          .map((name) => name.slice(0, -'.txt'.length))
    : [];

describe.skipIf(ids.length === 0)('Receipt photos', () => {
    it('finds items and a total that add up to the answers', () => {
        const failed: string[] = [];
        for (const id of ids) {
            const lines = readFileSync(
                join(ROOT, 'ocr', `${id}.txt`),
                'utf8'
            ).split('\n');
            const truth: Truth = JSON.parse(
                readFileSync(join(ROOT, 'truth', `${id}.json`), 'utf8')
            );
            const scan = parseReceiptLines(lines);

            const items = scan.items.reduce(
                (sum, item) => sum + item.priceCents,
                0
            );
            const total =
                items + scan.taxCents + scan.tipCents + scan.discountCents;
            const expectedItems = truth.lines.reduce(
                (sum, line) => sum + toCents(line.total),
                0
            );
            const expectedTotal = toCents(truth.total ?? 0);
            if (items !== expectedItems || total !== expectedTotal) {
                failed.push(
                    `${id}: items ${items / 100} of ${expectedItems / 100}, total ${total / 100} of ${expectedTotal / 100}`
                );
            }
        }
        const passing = ids.length - failed.length;
        console.info(`${passing} of ${ids.length} receipts add up`);
        expect(
            passing,
            `These did not add up:\n${failed.join('\n')}`
        ).toBeGreaterThanOrEqual(MIN_PASSING);
    });
});
