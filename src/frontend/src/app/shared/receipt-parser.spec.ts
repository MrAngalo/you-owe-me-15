import { parseReceiptLines } from './receipt-parser';

describe('parseReceiptLines', () => {
    it('sorts a grocery receipt into items, tax and discount', () => {
        const scan = parseReceiptLines([
            'FRESH MARKET',
            '123 Main St',
            '12/04/2026 10:31',
            '0004011 BANANAS            1.29 F',
            'WHOLE MILK 1GAL            3.99',
            '2 @ 1.50',
            'GREEK YOGURT      3.00',
            'COUPON            1.00-',
            'SUBTOTAL          7.28',
            'TAX               0.51',
            'TOTAL             7.79',
            'VISA              7.79'
        ]);
        expect(scan.items).toEqual([
            { description: 'BANANAS', priceCents: 129 },
            { description: 'WHOLE MILK 1GAL', priceCents: 399 },
            { description: 'GREEK YOGURT', priceCents: 300 }
        ]);
        expect(scan.discountCents).toBe(-100);
        expect(scan.taxCents).toBe(51);
        expect(scan.tipCents).toBe(0);
        // 1.29 + 3.99 + 3.00 = 8.28, minus the coupon is the 7.28 printed
        expect(scan.mismatch).toBeNull();
    });

    it('reads a restaurant receipt with a tip', () => {
        const scan = parseReceiptLines([
            'Burger                $12.50',
            'Fries                  $4.00',
            'Sub Total             $16.50',
            'Sales Tax              $1.32',
            'Tip                    $3.00',
            'Total                 $20.82'
        ]);
        expect(scan.items).toHaveLength(2);
        expect(scan.taxCents).toBe(132);
        expect(scan.tipCents).toBe(300);
        expect(scan.mismatch).toBeNull();
    });

    it('fixes letters the reader took for digits', () => {
        const scan = parseReceiptLines([
            'TACOS              1O.5O',
            'SUBT0TAL           1O.5O',
            'TAX                O.S2'
        ]);
        expect(scan.items).toEqual([
            { description: 'TACOS', priceCents: 1050 }
        ]);
        expect(scan.taxCents).toBe(52);
        expect(scan.mismatch).toBeNull();
    });

    it('ignores what is printed below the total', () => {
        const scan = parseReceiptLines([
            'PIZZA          9.00',
            'TOTAL          9.00',
            'TAX 7%         0.63',
            'SAVINGS        2.00'
        ]);
        expect(scan.items).toHaveLength(1);
        expect(scan.taxCents).toBe(0);
        expect(scan.discountCents).toBe(0);
    });

    it('reports items that do not add up to the subtotal', () => {
        const scan = parseReceiptLines([
            'PIZZA          9.00',
            'SODA           2.00',
            'SUBTOTAL      13.00'
        ]);
        expect(scan.mismatch).toEqual({
            subtotalCents: 1300,
            itemsCents: 1100
        });
    });

    it('finds nothing in text without numbers', () => {
        const scan = parseReceiptLines(['', 'THANK YOU', 'Please come again']);
        expect(scan.items).toEqual([]);
        expect(scan.mismatch).toBeNull();
    });

    it('reads thousands separators and a quantity column', () => {
        // Rupiah has no cents, so 25,000 is twenty-five thousand
        const scan = parseReceiptLines([
            "Goblin's Mace     1        25,000",
            'Mozarella Hot Dog     2        38,000',
            'Chili Pepper Croquette   1   14,000',
            'Cheese Croquette   1   14,000',
            'Plastik Amook   1      0',
            'SUBTOTAL     91,000',
            'GRANDTOTAL   Rp. 91,000'
        ]);
        expect(scan.items).toEqual([
            { description: "Goblin's Mace", priceCents: 2500000 },
            { description: 'Mozarella Hot Dog', priceCents: 3800000 },
            { description: 'Chili Pepper Croquette', priceCents: 1400000 },
            { description: 'Cheese Croquette', priceCents: 1400000 },
            { description: 'Plastik Amook', priceCents: 0 }
        ]);
        expect(scan.mismatch).toBeNull();
    });

    it('reads thousands and cents together in both styles', () => {
        const scan = parseReceiptLines([
            'Laptop bag      1,250.00',
            'Brot            1.250,00',
            'Kaese           2,50'
        ]);
        expect(scan.items.map((item) => item.priceCents)).toEqual([
            125000, 125000, 250
        ]);
    });

    it('reads whole numbers without a separator', () => {
        const scan = parseReceiptLines([
            'Y.B.BAT        46000',
            'Nasi Goreng Rp 25.000',
            'TOTAL          71000'
        ]);
        expect(scan.items).toEqual([
            { description: 'Y.B.BAT', priceCents: 4600000 },
            { description: 'Nasi Goreng', priceCents: 2500000 }
        ]);
    });

    it('takes the name from the line above a quantity line', () => {
        const scan = parseReceiptLines([
            'SAMS COFFEE',
            'CINNAMON SUGAR',
            '1 x 17,000                    17,000',
            'ORGANIC APPLES',
            '2 @ 1.50                      3.00',
            'SUBTOTAL 17,003.00'
        ]);
        expect(scan.items).toEqual([
            { description: 'CINNAMON SUGAR', priceCents: 1700000 },
            { description: 'ORGANIC APPLES', priceCents: 300 }
        ]);
        expect(scan.mismatch).toBeNull();
    });

    it('does not give header lines to an item', () => {
        const scan = parseReceiptLines([
            'FRESH MARKET',
            '123 Main St',
            '12/04/2026 10:31',
            'MILK            3.99'
        ]);
        expect(scan.items).toEqual([{ description: 'MILK', priceCents: 399 }]);
    });

    it('cuts a long name at a word, within what the form accepts', () => {
        const words = 'Word '.repeat(19).trim();
        const scan = parseReceiptLines([
            `${words} Supercalifragilistic     3.00`
        ]);
        expect(scan.items[0].description).toBe(words);
        expect(scan.items[0].description.length).toBeLessThanOrEqual(100);
    });

    it('leaves out dates and numbers too long to be amounts', () => {
        const scan = parseReceiptLines([
            'Opened 12.04.26',
            'Account 123456789012',
            'TOTAL 0.00'
        ]);
        expect(scan.items).toEqual([]);
    });
});
