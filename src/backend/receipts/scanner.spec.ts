import { ScanError, createReceiptScanner, normalizeScan } from "./scanner";

describe("normalizeScan", () => {
    it("turns dollars into cents and keeps the merchant and date", () => {
        const scan = normalizeScan({
            merchant: "  In-N-Out  Burger ",
            date: "2026-04-12",
            items: [{ name: "Hamburger", quantity: 1, total_price: 2.1 }]
        });

        expect(scan).toEqual({
            merchant: "In-N-Out Burger",
            date: "2026-04-12",
            items: [{ description: "Hamburger", priceCents: 210 }],
            adjustments: [],
            totalCents: null
        });
    });

    it("answers the printed total, so the form can compare it to its own", () => {
        const items = [{ name: "Soup", quantity: 1, total_price: 5 }];

        expect(normalizeScan({ items, total: 5.4 }).totalCents).toBe(540);
        expect(normalizeScan({ items }).totalCents).toBeNull();
        expect(
            normalizeScan({ items, total: 99_999_999 }).totalCents
        ).toBeNull();
    });

    it("rounds a price to the cent without float drift", () => {
        const scan = normalizeScan({
            items: [{ name: "Water", quantity: 1, total_price: 0.29 }]
        });

        // 0.29 * 100 is 28.999999999999996 in floating point
        expect(scan.items[0].priceCents).toBe(29);
    });

    it("shows how many were bought when the price is for several", () => {
        const scan = normalizeScan({
            items: [
                { name: "Bud Light", quantity: 2, total_price: 7.4 },
                { name: "Coffee", quantity: 1, total_price: 3.25 },
                { name: "Tea", total_price: 2 }
            ]
        });

        expect(scan.items.map((item) => item.description)).toEqual([
            "Bud Light x2",
            "Coffee",
            "Tea"
        ]);
    });

    it("moves discounts out of the items into one negative adjustment", () => {
        const scan = normalizeScan({
            items: [
                { name: "Soap", quantity: 1, total_price: 12.99 },
                { name: "Coupon", quantity: 1, total_price: -3.2 },
                { name: "Comp", quantity: 1, total_price: -4 }
            ]
        });

        expect(scan.items).toEqual([{ description: "Soap", priceCents: 1299 }]);
        expect(scan.adjustments).toEqual([
            { name: "Discount", amountCents: -720 }
        ]);
    });

    it("adds tax as an adjustment, and leaves it out when missing, zero or negative", () => {
        const items = [{ name: "Soup", quantity: 1, total_price: 5 }];

        expect(normalizeScan({ items, tax: 0.4 }).adjustments).toEqual([
            { name: "Tax", amountCents: 40 }
        ]);
        expect(normalizeScan({ items, tax: 0 }).adjustments).toEqual([]);
        expect(normalizeScan({ items, tax: -1 }).adjustments).toEqual([]);
        expect(normalizeScan({ items, tax: null }).adjustments).toEqual([]);
    });

    it("keeps a tip that brings the items to the printed total", () => {
        const scan = normalizeScan({
            items: [{ name: "Tacos", quantity: 1, total_price: 50.05 }],
            tax: 5.46,
            tip: 9.01,
            total: 64.52
        });

        expect(scan.adjustments).toEqual([
            { name: "Tax", amountCents: 546 },
            { name: "Tip", amountCents: 901 }
        ]);
    });

    it("drops a tip that was only suggested on the receipt", () => {
        const scan = normalizeScan({
            items: [{ name: "Burger", quantity: 1, total_price: 63.75 }],
            tax: 5.5,
            // The printed total has no tip in it
            tip: 13.85,
            total: 69.25
        });

        expect(scan.adjustments).toEqual([{ name: "Tax", amountCents: 550 }]);
    });

    it("drops a tip when the receipt total was not read", () => {
        const scan = normalizeScan({
            items: [{ name: "Burger", quantity: 1, total_price: 10 }],
            tip: 2
        });

        expect(scan.adjustments).toEqual([]);
    });

    it("counts discounts when it checks the tip", () => {
        const scan = normalizeScan({
            items: [
                { name: "Pizza", quantity: 1, total_price: 20 },
                { name: "Coupon", quantity: 1, total_price: -5 }
            ],
            tip: 3,
            total: 18
        });

        expect(scan.adjustments).toEqual([
            { name: "Discount", amountCents: -500 },
            { name: "Tip", amountCents: 300 }
        ]);
    });

    it("leaves out the lines that sum up the receipt", () => {
        const scan = normalizeScan({
            items: [
                { name: "Eggs", quantity: 1, total_price: 1.37 },
                { name: "SUBTOTAL", quantity: 0, total_price: 1.37 },
                { name: "Sales Tax", quantity: 1, total_price: 0.1 },
                { name: "TOTAL", quantity: 0, total_price: 1.47 },
                { name: "Total Wine", quantity: 1, total_price: 20 }
            ]
        });

        // A name that only starts with those words is a real item, as "Total Wine" might be
        expect(scan.items.map((item) => item.description)).toEqual([
            "Eggs",
            "Total Wine"
        ]);
    });

    it.each([
        "Sales Tax 8%",
        "State Tax",
        "CA Tax 0.08",
        "Tax (8.25%)",
        "Tax:"
    ])("leaves out the tax line %j", (name) => {
        const scan = normalizeScan({
            items: [
                { name: "Eggs", quantity: 1, total_price: 1.37 },
                { name: name, quantity: 1, total_price: 0.1 }
            ],
            tax: 0.1
        });

        expect(scan.items.map((item) => item.description)).toEqual(["Eggs"]);
        // The tax is added once, from the tax the model read
        expect(scan.adjustments).toEqual([{ name: "Tax", amountCents: 10 }]);
    });

    it("takes the tax from the tax lines when the model gives none", () => {
        const scan = normalizeScan({
            items: [
                { name: "Eggs", quantity: 1, total_price: 1.37 },
                { name: "State Tax", quantity: 1, total_price: 0.1 },
                { name: "City Tax", quantity: 1, total_price: 0.05 }
            ]
        });

        expect(scan.items).toHaveLength(1);
        expect(scan.adjustments).toEqual([{ name: "Tax", amountCents: 15 }]);
    });

    it("prefers the tax the model gives over the tax lines", () => {
        const scan = normalizeScan({
            items: [
                { name: "Eggs", quantity: 1, total_price: 1.37 },
                { name: "Sales Tax", quantity: 1, total_price: 0.1 }
            ],
            tax: 0.12
        });

        expect(scan.adjustments).toEqual([{ name: "Tax", amountCents: 12 }]);
    });

    it.each(["Tip", "GRATUITY", "Tip 18%"])(
        "leaves out the tip line %j, which the tip adjustment covers",
        (name) => {
            const scan = normalizeScan({
                items: [
                    { name: "Burger", quantity: 1, total_price: 10 },
                    { name, quantity: 1, total_price: 2 }
                ],
                tip: 2,
                total: 12
            });

            expect(scan.items.map((item) => item.description)).toEqual([
                "Burger"
            ]);
            expect(scan.adjustments).toEqual([
                { name: "Tip", amountCents: 200 }
            ]);
        }
    );

    it("falls back to the tax lines when the tax the model gives is too large", () => {
        const scan = normalizeScan({
            items: [
                { name: "Eggs", quantity: 1, total_price: 1.37 },
                { name: "Sales Tax", quantity: 1, total_price: 0.1 }
            ],
            tax: 99_999_999
        });

        expect(scan.adjustments).toEqual([{ name: "Tax", amountCents: 10 }]);
    });

    it("ignores a negative tax line, which is neither an item nor a discount", () => {
        const scan = normalizeScan({
            items: [
                { name: "Eggs", quantity: 1, total_price: 1.37 },
                { name: "Sales Tax", quantity: 1, total_price: -0.1 }
            ]
        });

        expect(scan.items).toHaveLength(1);
        expect(scan.adjustments).toEqual([]);
    });

    it("takes the tip from the tip line when the model gives none and the total agrees", () => {
        const scan = normalizeScan({
            items: [
                { name: "Burger", quantity: 1, total_price: 10 },
                { name: "Tip", quantity: 1, total_price: 2 }
            ],
            total: 12
        });

        expect(scan.items).toHaveLength(1);
        expect(scan.adjustments).toEqual([{ name: "Tip", amountCents: 200 }]);
    });

    it("drops the tip from a tip line that the total does not include", () => {
        const scan = normalizeScan({
            items: [
                { name: "Burger", quantity: 1, total_price: 10 },
                { name: "Tip 20%", quantity: 1, total_price: 2 }
            ],
            // A suggested tip, the receipt total has none in it
            total: 10
        });

        expect(scan.adjustments).toEqual([]);
    });

    it("keeps an item that only mentions tax", () => {
        const scan = normalizeScan({
            items: [{ name: "Tax-free snacks", quantity: 1, total_price: 4 }]
        });

        expect(scan.items).toHaveLength(1);
    });

    it("ignores a tax too large for the form when it checks the tip", () => {
        const scan = normalizeScan({
            items: [{ name: "Tacos", quantity: 1, total_price: 20 }],
            tax: 99_999_999,
            tip: 4,
            total: 24
        });

        // The form gets no tax, so the items and the tip add up to the total
        expect(scan.adjustments).toEqual([{ name: "Tip", amountCents: 400 }]);
    });

    it("ignores a discount too large for the form when it checks the tip", () => {
        const scan = normalizeScan({
            items: [
                { name: "Tacos", quantity: 1, total_price: 20 },
                { name: "Typo", quantity: 1, total_price: -9_000_000 },
                { name: "Typo 2", quantity: 1, total_price: -9_000_000 }
            ],
            tip: 4,
            total: 24
        });

        expect(scan.adjustments).toEqual([{ name: "Tip", amountCents: 400 }]);
    });

    it.each([
        ["2018-07-01", "2018-07-01"],
        ["7/1/2018", "2018-07-01"],
        ["07/01/18", "2018-07-01"],
        ["09/08/14", "2014-09-08"],
        ["13-Jul-2018", "2018-07-13"],
        ["Jul 13, 2018", "2018-07-13"],
        ["January 30, 2018", "2018-01-30"],
        ["2024-02-29", "2024-02-29"]
    ])("reads the date %s", (printed, expected) => {
        const scan = normalizeScan({
            date: printed,
            items: [{ name: "Soup", quantity: 1, total_price: 5 }]
        });

        expect(scan.date).toBe(expected);
    });

    it.each(["13/25/2018", "2023-02-30", "yesterday", "", "2018"])(
        "drops the date %j, which is not a real date",
        (printed) => {
            const scan = normalizeScan({
                date: printed,
                items: [{ name: "Soup", quantity: 1, total_price: 5 }]
            });

            expect(scan.date).toBeNull();
        }
    );

    it("drops an empty merchant", () => {
        const scan = normalizeScan({
            merchant: "   ",
            items: [{ name: "Soup", quantity: 1, total_price: 5 }]
        });

        expect(scan.merchant).toBeNull();
    });

    it("names an item that came without a name", () => {
        const scan = normalizeScan({
            items: [{ name: "  ", quantity: 1, total_price: 5 }]
        });

        expect(scan.items[0].description).toBe("Item");
    });

    it("keeps a description within 100 characters, quantity included", () => {
        const scan = normalizeScan({
            items: [{ name: "x".repeat(300), quantity: 12, total_price: 5 }]
        });

        expect(scan.items[0].description).toHaveLength(100);
        expect(scan.items[0].description.endsWith(" x12")).toBe(true);
    });

    it("skips a price too large for the form", () => {
        const scan = normalizeScan({
            items: [
                { name: "Typo", quantity: 1, total_price: 99_999_999 },
                { name: "Soup", quantity: 1, total_price: 5 }
            ]
        });

        expect(scan.items.map((item) => item.description)).toEqual(["Soup"]);
    });

    it("keeps at most 100 items", () => {
        const scan = normalizeScan({
            items: Array.from({ length: 120 }, (_, i) => ({
                name: `Item ${i}`,
                quantity: 1,
                total_price: 1
            }))
        });

        expect(scan.items).toHaveLength(100);
    });

    it("checks the tip against the items it keeps", () => {
        const scan = normalizeScan({
            items: Array.from({ length: 120 }, (_, i) => ({
                name: `Item ${i}`,
                quantity: 1,
                total_price: 1
            })),
            tip: 10,
            // The 100 kept items and the tip add up to this
            total: 110
        });

        expect(scan.adjustments).toEqual([{ name: "Tip", amountCents: 1000 }]);
    });

    it("fails as unreadable when there are no items", () => {
        expect(() => normalizeScan({ items: [] })).toThrow(ScanError);
        expect(() =>
            normalizeScan({
                items: [{ name: "Coupon", quantity: 1, total_price: -1 }]
            })
        ).toThrow(ScanError);
    });

    it("fails as unreadable when the answer has an unexpected shape", () => {
        expect(() => normalizeScan({ items: "none" })).toThrow(
            expect.objectContaining({ kind: "unreadable" })
        );
        expect(() => normalizeScan(null)).toThrow(ScanError);
    });
});

describe("createReceiptScanner", () => {
    const image = Buffer.from("fake image");

    function answerWith(content: string, status = 200) {
        const fetchMock = vi.fn().mockResolvedValue(
            new Response(JSON.stringify({ message: { content } }), {
                status
            })
        );
        vi.stubGlobal("fetch", fetchMock);
        return fetchMock;
    }

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    it("sends the image to the model and normalizes its answer", async () => {
        vi.stubEnv("OLLAMA_URL", "http://ollama.test:11434");
        vi.stubEnv("OLLAMA_MODEL", "some-model");
        const fetchMock = answerWith(
            JSON.stringify({
                merchant: "Cafe",
                items: [{ name: "Coffee", quantity: 1, total_price: 3.25 }]
            })
        );

        const scan = await createReceiptScanner().scan(image);

        expect(scan.items).toEqual([
            { description: "Coffee", priceCents: 325 }
        ]);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe("http://ollama.test:11434/api/chat");
        const body = JSON.parse(init.body);
        expect(body.model).toBe("some-model");
        expect(body.think).toBe(false);
        expect(body.messages[0].images).toEqual([image.toString("base64")]);
    });

    it("defaults to the local Ollama and the 2B model", async () => {
        vi.stubEnv("OLLAMA_URL", "");
        vi.stubEnv("OLLAMA_MODEL", "");
        const fetchMock = answerWith(
            JSON.stringify({
                items: [{ name: "Coffee", quantity: 1, total_price: 3.25 }]
            })
        );

        await createReceiptScanner().scan(image);

        expect(fetchMock.mock.calls[0][0]).toBe(
            "http://localhost:11434/api/chat"
        );
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe(
            "qwen3-vl:2b-instruct"
        );
    });

    it("fails as unavailable when Ollama cannot be reached", async () => {
        vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("refused")));

        await expect(createReceiptScanner().scan(image)).rejects.toMatchObject({
            kind: "unavailable"
        });
    });

    it("fails as unavailable when Ollama takes too long", async () => {
        vi.stubGlobal(
            "fetch",
            vi
                .fn()
                .mockRejectedValue(
                    new DOMException("The operation timed out", "TimeoutError")
                )
        );

        await expect(createReceiptScanner().scan(image)).rejects.toMatchObject({
            kind: "unavailable"
        });
    });

    it("gives the request a time limit", async () => {
        const fetchMock = answerWith(
            JSON.stringify({
                items: [{ name: "Coffee", quantity: 1, total_price: 3.25 }]
            })
        );

        await createReceiptScanner().scan(image);

        expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    });

    it("stops the request when the caller aborts", async () => {
        const fetchMock = answerWith(
            JSON.stringify({
                items: [{ name: "Coffee", quantity: 1, total_price: 3.25 }]
            })
        );
        const caller = new AbortController();

        await createReceiptScanner().scan(image, caller.signal);
        const sent = fetchMock.mock.calls[0][1].signal as AbortSignal;
        expect(sent.aborted).toBe(false);

        caller.abort();

        expect(sent.aborted).toBe(true);
    });

    it("fails as unavailable when Ollama answers with an error", async () => {
        answerWith("model not found", 404);

        await expect(createReceiptScanner().scan(image)).rejects.toMatchObject({
            kind: "unavailable"
        });
    });

    it("fails as unreadable when the answer is not JSON, as when it was cut off", async () => {
        answerWith('{"items": [{"name": "Cof');

        await expect(createReceiptScanner().scan(image)).rejects.toMatchObject({
            kind: "unreadable"
        });
    });
});
