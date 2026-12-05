import { createReceiptScanner, normalizeScan } from "./scanner";

describe("normalizeScan", () => {
    it("normalizes merchant, date, quantities and money without float drift", () => {
        const scan = normalizeScan({
            merchant: "  In-N-Out  Burger ",
            date: "2026-04-12",
            items: [
                { name: "Hamburger", quantity: 1, total_price: 2.1 },
                // 0.29 * 100 is 28.999999999999996 in floating point
                { name: "Water", total_price: 0.29 },
                { name: "Bud Light", quantity: 2, total_price: 7.4 }
            ],
            total: 9.79
        });

        expect(scan).toEqual({
            merchant: "In-N-Out Burger",
            date: "2026-04-12",
            items: [
                { description: "Hamburger", priceCents: 210 },
                { description: "Water", priceCents: 29 },
                { description: "Bud Light x2", priceCents: 740 }
            ],
            adjustments: [],
            totalCents: 979
        });
    });

    it("defaults blank text and bounds descriptions including quantity", () => {
        const scan = normalizeScan({
            merchant: "   ",
            items: [
                { name: "  ", total_price: 5 },
                { name: "x".repeat(300), quantity: 12, total_price: 5 }
            ]
        });

        expect(scan).toEqual({
            merchant: null,
            date: null,
            items: [
                { description: "Item", priceCents: 500 },
                { description: "x".repeat(96) + " x12", priceCents: 500 }
            ],
            adjustments: [],
            totalCents: null
        });
    });

    it("drops out-of-range item prices and printed totals", () => {
        const scan = normalizeScan({
            items: [
                { name: "Typo", total_price: 99_999_999 },
                { name: "Soup", total_price: 5 }
            ],
            total: 99_999_999
        });

        expect(scan.items).toEqual([{ description: "Soup", priceCents: 500 }]);
        expect(scan.totalCents).toBeNull();
    });

    it("drops summary lines without discarding legitimate item names", () => {
        const scan = normalizeScan({
            items: [
                { name: "Total Wine", total_price: 20 },
                { name: "Tax-free snacks", total_price: 4 },
                { name: "SUBTOTAL", total_price: 24 },
                { name: "TOTAL", total_price: 24 }
            ]
        });

        expect(scan.items).toEqual([
            { description: "Total Wine", priceCents: 2000 },
            { description: "Tax-free snacks", priceCents: 400 }
        ]);
        expect(scan.adjustments).toEqual([]);
    });

    it.each([
        {
            name: "prefers reported tax over tax lines",
            tax: 0.12,
            lines: [{ name: "Sales Tax 8%", total_price: 0.1 }],
            adjustments: [{ name: "Tax", amountCents: 12 }]
        },
        {
            name: "falls back to the sum of multiple tax lines",
            tax: undefined,
            lines: [
                { name: "State Tax", total_price: 0.1 },
                { name: "City Tax:", total_price: 0.05 }
            ],
            adjustments: [{ name: "Tax", amountCents: 15 }]
        },
        {
            name: "falls back when reported tax is too large",
            tax: 99_999_999,
            lines: [{ name: "CA Tax 0.08", total_price: 0.1 }],
            adjustments: [{ name: "Tax", amountCents: 10 }]
        },
        {
            name: "ignores negative tax lines rather than making discounts",
            tax: undefined,
            lines: [{ name: "Tax (8.25%)", total_price: -0.1 }],
            adjustments: []
        },
        {
            name: "does not turn negative reported tax into a credit",
            tax: -1,
            lines: [],
            adjustments: []
        }
    ])("$name", ({ tax, lines, adjustments }) => {
        const scan = normalizeScan({
            items: [{ name: "Eggs", total_price: 1.37 }, ...lines],
            tax
        });

        expect(scan.items).toEqual([{ description: "Eggs", priceCents: 137 }]);
        expect(scan.adjustments).toEqual(adjustments);
    });

    it.each([
        ["accepts reported tip over tip lines", "Tip 18%", 3, 2, 13, 200],
        ["rejects a suggested reported tip", "Tip", 2, 2, 11, 0],
        [
            "tries gratuity when reported tip does not reconcile",
            "GRATUITY",
            3,
            2,
            14,
            300
        ],
        [
            "rejects a tip without a printed total",
            "GRATUITY",
            2,
            2,
            undefined,
            0
        ],
        [
            "falls back to a reconciled tip line",
            "GRATUITY",
            2,
            undefined,
            13,
            200
        ],
        ["rejects a suggested tip line", "Tip 20%", 2, undefined, 11, 0]
    ])("%s", (_label, name, lineTip, tip, total, acceptedTip) => {
        const scan = normalizeScan({
            items: [
                { name: "Burger", total_price: 10 },
                { name, total_price: lineTip }
            ],
            tax: 1,
            tip,
            total
        });

        expect(scan.items).toEqual([
            { description: "Burger", priceCents: 1000 }
        ]);
        expect(scan.adjustments).toEqual([
            { name: "Tax", amountCents: 100 },
            ...(acceptedTip ? [{ name: "Tip", amountCents: acceptedTip }] : [])
        ]);
    });

    it("combines discounts as one adjustment and counts them when reconciling a tip", () => {
        const scan = normalizeScan({
            items: [
                { name: "Pizza", total_price: 20 },
                { name: "Coupon", total_price: -3.2 },
                { name: "Comp", total_price: -1.8 }
            ],
            tip: 3,
            total: 18
        });

        expect(scan.items).toEqual([
            { description: "Pizza", priceCents: 2000 }
        ]);
        expect(scan.adjustments).toEqual([
            { name: "Discount", amountCents: -500 },
            { name: "Tip", amountCents: 300 }
        ]);
    });

    it.each([
        ["tax", 99_999_999, []],
        [
            "summed discounts",
            undefined,
            [
                { name: "Typo", total_price: -9_000_000 },
                { name: "Typo 2", total_price: -9_000_000 }
            ]
        ]
    ])(
        "ignores oversized %s when reconciling a tip",
        (_label, tax, discounts) => {
            const scan = normalizeScan({
                items: [{ name: "Tacos", total_price: 20 }, ...discounts],
                tax,
                tip: 4,
                total: 24
            });

            expect(scan.adjustments).toEqual([
                { name: "Tip", amountCents: 400 }
            ]);
        }
    );

    it("reconciles tips against only the first 100 retained items", () => {
        const scan = normalizeScan({
            items: Array.from({ length: 120 }, (_, i) => ({
                name: `Item ${i}`,
                total_price: 1
            })),
            tip: 10,
            // The 100 kept items and the tip add up to this
            total: 110
        });

        expect(scan.items).toHaveLength(100);
        expect(scan.items[99]).toEqual({
            description: "Item 99",
            priceCents: 100
        });
        expect(scan.adjustments).toEqual([{ name: "Tip", amountCents: 1000 }]);
    });

    it.each([
        ["7/1/2018", "2018-07-01"],
        ["09/08/14", "2014-09-08"],
        ["13-Jul-2018", "2018-07-13"],
        ["January 30, 2018", "2018-01-30"],
        ["2024-02-29", "2024-02-29"],
        ["2023-02-29", null],
        ["2026-04-31", null],
        ["13/25/2018", null],
        ["yesterday", null]
    ])("normalizes date %j to %j", (date, expected) => {
        expect(
            normalizeScan({
                date,
                items: [{ name: "Soup", total_price: 5 }]
            }).date
        ).toBe(expected);
    });

    it.each([
        ["null answer", null],
        ["malformed items", { items: "none" }],
        ["empty items", { items: [] }],
        ["discounts only", { items: [{ name: "Coupon", total_price: -1 }] }]
    ])("fails as unreadable for %s", (_label, answer) => {
        expect(() => normalizeScan(answer)).toThrow(
            expect.objectContaining({ kind: "unreadable" })
        );
    });
});

describe("createReceiptScanner", () => {
    const image = Buffer.from("fake image");
    const answer = JSON.stringify({
        merchant: "Cafe",
        items: [{ name: "Coffee", total_price: 3.25 }]
    });

    function answerWith(content: string) {
        const fetchMock = vi
            .fn()
            .mockResolvedValue(
                new Response(JSON.stringify({ message: { content } }))
            );
        vi.stubGlobal("fetch", fetchMock);
        return fetchMock;
    }

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    it.each([
        [
            "configured",
            "http://ollama.test:11434",
            "some-model",
            "http://ollama.test:11434",
            "some-model"
        ],
        ["default", "", "", "http://localhost:11434", "qwen3-vl:2b-instruct"]
    ])(
        "sends the %s Ollama request and normalizes its answer",
        async (_label, url, model, expectedUrl, expectedModel) => {
            vi.stubEnv("OLLAMA_URL", url);
            vi.stubEnv("OLLAMA_MODEL", model);
            const fetchMock = answerWith(answer);

            const scan = await createReceiptScanner().scan(image);

            expect(scan.items).toEqual([
                { description: "Coffee", priceCents: 325 }
            ]);
            const [sentUrl, init] = fetchMock.mock.calls[0];
            expect(sentUrl).toBe(`${expectedUrl}/api/chat`);
            expect(init.method).toBe("POST");
            expect(init.headers).toEqual({
                "Content-Type": "application/json"
            });
            expect(JSON.parse(init.body)).toMatchObject({
                model: expectedModel,
                stream: false,
                think: false,
                options: { temperature: 0, num_ctx: 8192, num_predict: 4096 },
                format: { type: "object", required: ["items", "total"] },
                messages: [{ role: "user", images: [image.toString("base64")] }]
            });
        }
    );

    it.each([
        { name: "connection failure", error: new Error("refused") },
        {
            name: "timeout rejection",
            error: new DOMException("The operation timed out", "TimeoutError")
        },
        {
            name: "HTTP error",
            response: new Response("model not found", { status: 404 })
        }
    ])("maps $name to unavailable", async ({ error, response }) => {
        const fetchMock = vi.fn();
        if (error) {
            fetchMock.mockRejectedValue(error);
        } else {
            fetchMock.mockResolvedValue(response);
        }
        vi.stubGlobal("fetch", fetchMock);

        await expect(createReceiptScanner().scan(image)).rejects.toMatchObject({
            kind: "unavailable"
        });
    });

    // A request that never answers, and fails the way fetch does once its signal aborts
    function stubHangingFetch() {
        vi.stubGlobal(
            "fetch",
            vi.fn(
                (_url: string, init: RequestInit) =>
                    new Promise((_resolve, reject) => {
                        init.signal!.addEventListener("abort", () =>
                            reject(init.signal!.reason)
                        );
                    })
            )
        );
    }

    it("stops a request that is still waiting after 3 minutes", async () => {
        vi.useFakeTimers();
        // The timeout signal of Node does not follow fake timers, so this one is built on them
        vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
            const controller = new AbortController();
            setTimeout(
                () =>
                    controller.abort(
                        new DOMException("timed out", "TimeoutError")
                    ),
                ms
            );
            return controller.signal;
        });
        stubHangingFetch();
        let settled = false;
        const result = createReceiptScanner().scan(image);
        const outcome = expect(result).rejects.toMatchObject({
            kind: "unavailable"
        });
        result.catch(() => (settled = true));

        await vi.advanceTimersByTimeAsync(179_999);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);

        await outcome;
        expect(settled).toBe(true);
    });

    it("stops the request when the caller cancels", async () => {
        stubHangingFetch();
        const caller = new AbortController();

        const result = createReceiptScanner().scan(image, caller.signal);
        caller.abort();

        await expect(result).rejects.toMatchObject({ kind: "unavailable" });
    });

    it("fails as unreadable when the answer is not JSON, as when it was cut off", async () => {
        answerWith('{"items": [{"name": "Cof');

        await expect(createReceiptScanner().scan(image)).rejects.toMatchObject({
            kind: "unreadable"
        });
    });
});
