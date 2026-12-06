import { asc, eq } from "drizzle-orm";
import express from "express";
import fs from "fs";
import { Server } from "http";
import { AddressInfo } from "net";
import os from "os";
import path from "path";
import { sessions, users } from "../auth/models";
import { apiErrorHandler, apiNotFound } from "../core/api-errors";
import { AppDatabase, openDatabase } from "../core/database";
import { createToken, hashToken } from "../core/token";
import {
    ReceiptStatus,
    receiptAllocations,
    receiptLines,
    receiptParticipants,
    receipts
} from "./models";
import { createReceiptsRouter } from "./routes";
import { ScanError, ScannedReceipt } from "./scanner";

let database: AppDatabase;
let server: Server;
let baseUrl: string;
let mediaDir: string;
const scan =
    vi.fn<(image: Buffer, signal?: AbortSignal) => Promise<ScannedReceipt>>();
// A real 2x2 white JPEG, so the header check has dimensions to read
const image = Buffer.from(
    "/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKpAB//Z",
    "base64"
);

beforeEach(async () => {
    database = await openDatabase(":memory:");
    mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), "receipts-"));
    scan.mockReset();

    const app = express();
    app.use(express.json());
    app.use(
        "/api/receipts",
        createReceiptsRouter(database.db, { scan }, mediaDir)
    );
    app.use("/api", apiNotFound);
    app.use("/api", apiErrorHandler);

    // Port 0 lets the system pick a free port
    server = await new Promise<Server>((resolve) => {
        const listening = app.listen(0, () => resolve(listening));
    });
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://localhost:${port}/api/receipts`;
});

afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    // Fetch keeps connections open, which would make close wait for them
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await database.close();
    fs.rmSync(mediaDir, { recursive: true, force: true });
});

function list(cookie?: string): Promise<Response> {
    return fetch(baseUrl, { headers: cookie ? { cookie } : {} });
}

// Adds a user with a live session, returns the user id and the Cookie header
async function addSignedInUser(
    username: string
): Promise<{ id: string; cookie: string }> {
    const [user] = await database.db
        .insert(users)
        .values({
            username,
            email: `${username}@test.dev`,
            password: "unused"
        })
        .returning({ id: users.id });

    const token = createToken();
    await database.db.insert(sessions).values({
        tokenHash: hashToken(token),
        userId: user.id,
        expiresAt: new Date(Date.now() + 60_000)
    });
    return { id: user.id, cookie: `session=${token}` };
}

// Adds a receipt with a participant row for each person besides the owner
async function addReceipt(
    ownerId: string,
    name: string,
    {
        status = "draft",
        updatedAt = new Date(),
        others = 0
    }: {
        status?: ReceiptStatus;
        updatedAt?: Date;
        others?: number;
    } = {}
): Promise<string> {
    const [receipt] = await database.db
        .insert(receipts)
        .values({
            ownerId,
            name,
            receiptDate: "2026-04-12",
            status,
            updatedAt,
            totalCents: 1234
        })
        .returning({ id: receipts.id });

    if (others > 0) {
        await database.db.insert(receiptParticipants).values(
            Array.from({ length: others }, (_, i) => ({
                receiptId: receipt.id,
                name: `Person ${i + 1}`
            }))
        );
    }
    return receipt.id;
}

describe("GET /", () => {
    it("answers 401 without a session", async () => {
        expect((await list()).status).toBe(401);
    });

    it("answers an empty list when the user has no receipts", async () => {
        const { cookie } = await addSignedInUser("alice");

        const res = await list(cookie);

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual([]);
    });

    it("lists only the receipts the user created", async () => {
        const alice = await addSignedInUser("alice");
        const bob = await addSignedInUser("bob");
        await addReceipt(alice.id, "Alice's own");
        await addReceipt(bob.id, "Bob's", { others: 1 });

        const res = await list(alice.cookie);
        const names = ((await res.json()) as { name: string }[]).map(
            (receipt) => receipt.name
        );

        expect(names).toEqual(["Alice's own"]);
    });

    it("counts only the owner on a receipt with no other people", async () => {
        const alice = await addSignedInUser("alice");
        await addReceipt(alice.id, "Solo");

        const res = await list(alice.cookie);

        expect(await res.json()).toMatchObject([{ name: "Solo", people: 1 }]);
    });

    it("counts the people on a receipt, the owner included", async () => {
        const alice = await addSignedInUser("alice");
        await addReceipt(alice.id, "Cabin", { status: "ready", others: 3 });

        const res = await list(alice.cookie);

        expect(await res.json()).toMatchObject([
            { name: "Cabin", people: 4, totalCents: 1234 }
        ]);
    });

    it("lists the most recently edited receipt first", async () => {
        const alice = await addSignedInUser("alice");
        await addReceipt(alice.id, "Old", { updatedAt: new Date(2026, 0, 1) });
        await addReceipt(alice.id, "New", { updatedAt: new Date(2026, 5, 1) });
        await addReceipt(alice.id, "Middle", {
            updatedAt: new Date(2026, 2, 1)
        });

        const res = await list(alice.cookie);
        const names = ((await res.json()) as { name: string }[]).map(
            (receipt) => receipt.name
        );

        expect(names).toEqual(["New", "Middle", "Old"]);
    });
});

const body = {
    name: "Cafe",
    receiptDate: "2026-04-12",
    items: [
        { description: "Coffee", priceCents: 325 },
        { description: "Bagel", priceCents: 275 }
    ],
    adjustments: [
        { name: "Tax", amountCents: 48 },
        { name: "Discount", amountCents: -100 }
    ]
};

// The form the page sends: the receipt as JSON text, and the photo as an optional file
function sendForm(
    method: "POST" | "PUT",
    url: string,
    cookie: string | undefined,
    payload: unknown,
    photo?: Buffer
) {
    const form = new FormData();
    form.append("receipt", JSON.stringify(payload));
    if (photo) {
        form.append(
            "image",
            new Blob([new Uint8Array(photo)], { type: "image/jpeg" }),
            "receipt.jpg"
        );
    }
    return fetch(url, {
        method,
        headers: cookie ? { cookie } : {},
        body: form
    });
}

function create(cookie: string | undefined, payload: unknown, photo?: Buffer) {
    return sendForm("POST", baseUrl, cookie, payload, photo);
}

function update(
    cookie: string | undefined,
    id: string,
    payload: unknown,
    photo?: Buffer
) {
    return sendForm("PUT", `${baseUrl}/${id}`, cookie, payload, photo);
}

function getImage(cookie: string, id: string) {
    return fetch(`${baseUrl}/${id}/image`, { headers: { cookie } });
}

// Every file under the media folder
function storedFiles(): string[] {
    return fs.existsSync(path.join(mediaDir, "receipts"))
        ? fs.readdirSync(path.join(mediaDir, "receipts"))
        : [];
}

describe("POST /", () => {
    it("answers 401 without a session", async () => {
        expect((await create(undefined, body)).status).toBe(401);
    });

    it("saves a draft with the lines in order and the total of all of them", async () => {
        const { id: userId, cookie } = await addSignedInUser("alice");

        const res = await create(cookie, body, image);

        expect(res.status).toBe(201);
        const { id } = (await res.json()) as { id: string };
        const [receipt] = await database.db
            .select()
            .from(receipts)
            .where(eq(receipts.id, id));
        expect(receipt).toMatchObject({
            ownerId: userId,
            name: "Cafe",
            receiptDate: "2026-04-12",
            status: "draft",
            totalCents: 548,
            imagePath: `receipts/${id}.jpg`
        });
        const lines = await database.db
            .select()
            .from(receiptLines)
            .where(eq(receiptLines.receiptId, id))
            .orderBy(asc(receiptLines.position));
        expect(
            lines.map((line) => [
                line.description,
                line.totalCents,
                line.isAdjustment
            ])
        ).toEqual([
            ["Coffee", 325, false],
            ["Bagel", 275, false],
            ["Tax", 48, true],
            ["Discount", -100, true]
        ]);
    });

    it("answers 400 when the total would be negative, and saves nothing", async () => {
        const { cookie } = await addSignedInUser("alice");

        const res = await create(
            cookie,
            {
                ...body,
                items: [{ description: "Soup", priceCents: 500 }],
                adjustments: [{ name: "Discount", amountCents: -600 }]
            },
            image
        );

        expect(res.status).toBe(400);
        expect(await database.db.select().from(receipts)).toEqual([]);
        expect(await database.db.select().from(receiptLines)).toEqual([]);
    });

    it("drops a NUL character, which Postgres cannot store, from the form and from the id of the path", async () => {
        const { cookie } = await addSignedInUser("alice");

        const res = await create(
            cookie,
            { ...body, name: "Ca\u0000fe" },
            image
        );

        expect(res.status).toBe(201);
        const { id } = (await res.json()) as { id: string };
        const [receipt] = await database.db
            .select()
            .from(receipts)
            .where(eq(receipts.id, id));
        expect(receipt.name).toBe("Cafe");
        const detail = await fetch(`${baseUrl}/${id}%00`, {
            headers: { cookie }
        });
        expect(detail.status).toBe(200);
    });

    it("answers 400 without a photo, and saves nothing", async () => {
        const { cookie } = await addSignedInUser("alice");

        const res = await create(cookie, body);

        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({
            error: "A receipt photo is required"
        });
        expect(await database.db.select().from(receipts)).toEqual([]);
        expect(await database.db.select().from(receiptLines)).toEqual([]);
    });

    it("answers 400 for a JSON body, as only the form is accepted", async () => {
        const { cookie } = await addSignedInUser("alice");

        const res = await fetch(baseUrl, {
            method: "POST",
            headers: { "content-type": "application/json", cookie },
            body: JSON.stringify(body)
        });

        expect(res.status).toBe(400);
        expect(await database.db.select().from(receipts)).toEqual([]);
    });

    it("keeps the photo, and only its owner can read it", async () => {
        const alice = await addSignedInUser("alice");
        const bob = await addSignedInUser("bob");

        const res = await create(alice.cookie, body, image);

        expect(res.status).toBe(201);
        const { id } = (await res.json()) as { id: string };
        expect(storedFiles()).toEqual([`${id}.jpg`]);
        const own = await getImage(alice.cookie, id);
        expect(own.status).toBe(200);
        expect(own.headers.get("content-type")).toBe("image/jpeg");
        // A cached copy would still show after signing out
        expect(own.headers.get("cache-control")).toBe("no-store");
        expect(Buffer.from(await own.arrayBuffer()).equals(image)).toBe(true);
        expect((await getImage(bob.cookie, id)).status).toBe(404);
    });

    it.each([
        ["not a JPEG", Buffer.from("not an image")],
        ["over 5 MB", Buffer.alloc(5 * 1024 * 1024 + 1)]
    ])(
        "answers 400 for a photo that is %s, and saves nothing",
        async (_label, photo) => {
            const { cookie } = await addSignedInUser("alice");

            const res = await create(cookie, body, photo);

            expect(res.status).toBe(400);
            expect(await database.db.select().from(receipts)).toEqual([]);
            expect(storedFiles()).toEqual([]);
        }
    );

    it("saves nothing when the photo cannot be kept", async () => {
        const { cookie } = await addSignedInUser("alice");
        // The file is written, then the save fails, so the receipt rolls back and the file goes
        const write = fs.writeFileSync;
        vi.spyOn(fs, "writeFileSync").mockImplementation((...args) => {
            write(...args);
            throw new Error("disk full");
        });

        const res = await create(cookie, body, image);

        expect(res.status).toBe(500);
        expect(await database.db.select().from(receipts)).toEqual([]);
        expect(await database.db.select().from(receiptLines)).toEqual([]);
        expect(storedFiles()).toEqual([]);
    });
});

describe("PUT /:id", () => {
    const edited = {
        name: "Diner",
        receiptDate: "2026-05-01",
        items: [{ description: "Pie", priceCents: 900 }],
        adjustments: []
    };

    // Saves a receipt with a photo, as the page would, and answers its id
    async function createWithPhoto(cookie: string): Promise<string> {
        const res = await create(cookie, body, image);
        return ((await res.json()) as { id: string }).id;
    }

    async function readReceipt(id: string) {
        const [receipt] = await database.db
            .select()
            .from(receipts)
            .where(eq(receipts.id, id));
        return receipt;
    }

    it.each([
        ["without an upload", undefined],
        ["with an unreadable upload", Buffer.from("not an image")]
    ])(
        "replaces the lines and total %s, and keeps the status and photo",
        async (_label, upload) => {
            const { cookie } = await addSignedInUser("alice");
            const id = await createWithPhoto(cookie);
            await database.db
                .update(receipts)
                .set({ status: "ready" })
                .where(eq(receipts.id, id));

            const res = await update(cookie, id, edited, upload);

            expect(res.status).toBe(200);
            expect(await readReceipt(id)).toMatchObject({
                name: "Diner",
                receiptDate: "2026-05-01",
                totalCents: 900,
                status: "ready",
                imagePath: `receipts/${id}.jpg`
            });
            const lines = await database.db
                .select()
                .from(receiptLines)
                .where(eq(receiptLines.receiptId, id));
            expect(
                lines.map((line) => [line.description, line.totalCents])
            ).toEqual([["Pie", 900]]);
            const photo = await getImage(cookie, id);
            expect(Buffer.from(await photo.arrayBuffer()).equals(image)).toBe(
                true
            );
            expect(storedFiles()).toEqual([`${id}.jpg`]);
        }
    );

    it("lets the last save replace an earlier edit", async () => {
        const { cookie } = await addSignedInUser("alice");
        const id = await createWithPhoto(cookie);
        expect((await update(cookie, id, edited)).status).toBe(200);

        const res = await update(cookie, id, body);

        expect(res.status).toBe(200);
        expect(await readReceipt(id)).toMatchObject({ name: "Cafe" });
        const detail = await fetch(`${baseUrl}/${id}`, { headers: { cookie } });
        expect(await detail.json()).toMatchObject({ items: body.items });
    });

    it("keeps the split of a line that comes back with its id, and deletes the rest with theirs", async () => {
        const { cookie } = await addSignedInUser("alice");
        const id = await createWithPhoto(cookie);
        const [coffee, bagel, tax, discount] = (
            await database.db
                .select()
                .from(receiptLines)
                .where(eq(receiptLines.receiptId, id))
                .orderBy(asc(receiptLines.position))
        ).map((line) => line.id);
        await database.db.insert(receiptAllocations).values(
            [coffee, bagel, tax, discount].map((lineId) => ({
                lineId,
                participantId: null,
                percent: 100
            }))
        );

        const res = await update(cookie, id, {
            ...body,
            // Coffee is repriced and Pie is new. Bagel and Discount are left out
            items: [
                { id: coffee, description: "Coffee", priceCents: 400 },
                { description: "Pie", priceCents: 500 }
            ],
            adjustments: [{ id: tax, name: "Tax", amountCents: 48 }]
        });

        const ids = (await res.json()) as {
            items: string[];
            adjustments: string[];
        };
        expect(ids.items[0]).toBe(coffee);
        expect(ids.adjustments).toEqual([tax]);
        expect([coffee, bagel, tax, discount]).not.toContain(ids.items[1]);
        const lines = await database.db
            .select()
            .from(receiptLines)
            .where(eq(receiptLines.receiptId, id))
            .orderBy(asc(receiptLines.position));
        expect(
            lines.map((line) => [line.id, line.description, line.totalCents])
        ).toEqual([
            [coffee, "Coffee", 400],
            [ids.items[1], "Pie", 500],
            [tax, "Tax", 48]
        ]);
        const shares = await database.db
            .select({ lineId: receiptAllocations.lineId })
            .from(receiptAllocations);
        expect(shares.map((share) => share.lineId).sort()).toEqual(
            [coffee, tax].sort()
        );
    });

    it("treats an id the receipt does not have, another receipt's id, or a repeated id as a new line", async () => {
        const { cookie } = await addSignedInUser("alice");
        const id = await createWithPhoto(cookie);
        const other = await createWithPhoto(cookie);
        const otherLines = await database.db
            .select()
            .from(receiptLines)
            .where(eq(receiptLines.receiptId, other));
        const [kept] = await database.db
            .select()
            .from(receiptLines)
            .where(eq(receiptLines.receiptId, id));

        const res = await update(cookie, id, {
            ...body,
            items: [
                { id: kept.id, description: "A", priceCents: 100 },
                { id: kept.id, description: "B", priceCents: 100 },
                { id: otherLines[0].id, description: "C", priceCents: 100 },
                { id: "unknown", description: "D", priceCents: 100 }
            ],
            adjustments: []
        });

        const { items } = (await res.json()) as { items: string[] };
        expect(items[0]).toBe(kept.id);
        expect(new Set([...items, otherLines[0].id]).size).toBe(5);
        // The other receipt is not touched
        expect(
            await database.db
                .select()
                .from(receiptLines)
                .where(eq(receiptLines.receiptId, other))
        ).toEqual(otherLines);
    });

    it("changes the status when the form sends one, while a new receipt is always a draft", async () => {
        const { cookie } = await addSignedInUser("alice");

        const created = await create(
            cookie,
            { ...body, status: "settled" },
            image
        );
        const { id } = (await created.json()) as { id: string };
        expect((await readReceipt(id)).status).toBe("draft");

        await update(cookie, id, { ...edited, status: "finalized" });
        expect((await readReceipt(id)).status).toBe("finalized");
    });
});

describe("DELETE /:id", () => {
    function remove(cookie: string, id: string) {
        return fetch(`${baseUrl}/${id}`, {
            method: "DELETE",
            headers: { cookie }
        });
    }

    async function createWithPhoto(cookie: string): Promise<string> {
        const res = await create(cookie, body, image);
        return ((await res.json()) as { id: string }).id;
    }

    it("deletes the receipt, its lines and its photo", async () => {
        const { cookie } = await addSignedInUser("alice");
        const id = await createWithPhoto(cookie);

        const res = await remove(cookie, id);

        expect(res.status).toBe(204);
        expect(await database.db.select().from(receipts)).toEqual([]);
        expect(await database.db.select().from(receiptLines)).toEqual([]);
        expect(storedFiles()).toEqual([]);
    });

    it("keeps the receipt and its lines when removing its photo fails", async () => {
        const { cookie } = await addSignedInUser("alice");
        const id = await createWithPhoto(cookie);
        vi.spyOn(fs, "rmSync").mockImplementationOnce(() => {
            throw new Error("remove denied");
        });

        const res = await remove(cookie, id);

        expect(res.status).toBe(500);
        expect(await database.db.select().from(receipts)).toHaveLength(1);
        expect(await database.db.select().from(receiptLines)).toHaveLength(4);
        const photo = await getImage(cookie, id);
        expect(Buffer.from(await photo.arrayBuffer()).equals(image)).toBe(true);
    });
});

describe("GET /:id", () => {
    function getReceipt(cookie: string, id: string) {
        return fetch(`${baseUrl}/${id}`, { headers: { cookie } });
    }

    it("answers the receipt as the form holds it, items and adjustments apart in order", async () => {
        const { id: userId, cookie } = await addSignedInUser("alice");
        const id = await addReceipt(userId, "Cafe");
        await database.db.insert(receiptLines).values([
            {
                id: "tax-id",
                receiptId: id,
                position: 2,
                description: "Tax",
                totalCents: 48,
                isAdjustment: true
            },
            {
                id: "coffee-id",
                receiptId: id,
                position: 0,
                description: "Coffee",
                totalCents: 325,
                isAdjustment: false
            },
            {
                id: "bagel-id",
                receiptId: id,
                position: 1,
                description: "Bagel",
                totalCents: 275,
                isAdjustment: false
            }
        ]);
        await database.db
            .update(receipts)
            .set({ imagePath: `receipts/${id}.jpg` })
            .where(eq(receipts.id, id));

        const res = await getReceipt(cookie, id);

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            id,
            name: "Cafe",
            receiptDate: "2026-04-12",
            status: "draft",
            items: [
                { id: "coffee-id", description: "Coffee", priceCents: 325 },
                { id: "bagel-id", description: "Bagel", priceCents: 275 }
            ],
            adjustments: [{ id: "tax-id", name: "Tax", amountCents: 48 }],
            hasImage: true
        });
    });
});

describe("split", () => {
    async function createWithPhoto(cookie: string): Promise<string> {
        const res = await create(cookie, body, image);
        return ((await res.json()) as { id: string }).id;
    }

    // The ids of the lines of a receipt, in the order they were entered
    async function lineIds(receiptId: string): Promise<string[]> {
        const lines = await database.db
            .select({ id: receiptLines.id })
            .from(receiptLines)
            .where(eq(receiptLines.receiptId, receiptId))
            .orderBy(asc(receiptLines.position));
        return lines.map((line) => line.id);
    }

    // Every line is split evenly between the owner and the person sent as sam
    const sam = { id: "sam", name: "Sam" };
    async function evenly(receiptId: string) {
        return (await lineIds(receiptId)).flatMap((lineId) => [
            { lineId, personId: null, percent: 50 },
            { lineId, personId: "sam", percent: 50 }
        ]);
    }

    function putSplit(cookie: string, id: string, payload: unknown) {
        return fetch(`${baseUrl}/${id}/split`, {
            method: "PUT",
            headers: { cookie, "content-type": "application/json" },
            body: JSON.stringify(payload)
        });
    }

    function getSplit(cookie: string, id: string) {
        return fetch(`${baseUrl}/${id}/split`, { headers: { cookie } });
    }

    function putPaid(cookie: string, id: string, payload: unknown) {
        return fetch(`${baseUrl}/${id}/paid`, {
            method: "PUT",
            headers: { cookie, "content-type": "application/json" },
            body: JSON.stringify(payload)
        });
    }

    // Who is paid on a receipt, in the order the people were added
    async function paidOf(receiptId: string) {
        const rows = await database.db
            .select({ paid: receiptParticipants.paid })
            .from(receiptParticipants)
            .where(eq(receiptParticipants.receiptId, receiptId))
            .orderBy(asc(receiptParticipants.position));
        return rows.map((row) => row.paid);
    }

    async function readStatus(id: string) {
        const [receipt] = await database.db
            .select({ status: receipts.status })
            .from(receipts)
            .where(eq(receipts.id, id));
        return receipt?.status;
    }

    it("saves the people and shares and reads them back, the owner as a null person", async () => {
        const { cookie } = await addSignedInUser("alice");
        const id = await createWithPhoto(cookie);
        const [first, second, third, last] = await lineIds(id);

        // The new people are named by ids of the page's own
        const res = await putSplit(cookie, id, {
            people: [
                { id: "a", name: "Sam" },
                { id: "b", name: "Kim" }
            ],
            allocations: [
                { lineId: first, personId: null, percent: 33 },
                { lineId: first, personId: "b", percent: 67 },
                { lineId: last, personId: "a", percent: 1 }
            ]
        });

        expect(res.status).toBe(200);
        const { people } = (await res.json()) as { people: string[] };
        expect(await (await getSplit(cookie, id)).json()).toEqual({
            people: [
                { id: people[0], name: "Sam", paid: false },
                { id: people[1], name: "Kim", paid: false }
            ],
            allocations: [
                { lineId: first, personId: null, percent: 33 },
                { lineId: first, personId: people[1], percent: 67 },
                { lineId: last, personId: people[0], percent: 1 }
            ],
            // Items first, then the adjustments
            lines: [
                { id: first, name: "Coffee", amountCents: 325 },
                { id: second, name: "Bagel", amountCents: 275 },
                { id: third, name: "Tax", amountCents: 48 },
                { id: last, name: "Discount", amountCents: -100 }
            ]
        });
    });

    it("keeps a person who comes back with their id, removes who is left out, and never changes the status", async () => {
        const { cookie } = await addSignedInUser("alice");
        const id = await createWithPhoto(cookie);
        await database.db
            .update(receipts)
            .set({ status: "settled" })
            .where(eq(receipts.id, id));
        const first = await putSplit(cookie, id, {
            people: [sam, { id: "kim", name: "Kim" }],
            allocations: await evenly(id)
        });
        const { people: before } = (await first.json()) as { people: string[] };

        const second = await putSplit(cookie, id, {
            // Sam comes back with their id, and Kim is left out. An id the receipt does not have is new
            people: [
                { id: before[0], name: "Samuel" },
                { id: "gone", name: "Lee" }
            ],
            allocations: [
                {
                    lineId: (await lineIds(id))[0],
                    personId: null,
                    percent: 100
                },
                {
                    lineId: (await lineIds(id))[1],
                    personId: "gone",
                    percent: 20
                },
                // A line the receipt no longer has
                { lineId: "deleted-line", personId: before[0], percent: 10 }
            ]
        });

        expect(second.status).toBe(200);
        const { people: after } = (await second.json()) as { people: string[] };
        expect(after[0]).toBe(before[0]);
        expect(before).not.toContain(after[1]);
        expect(await readStatus(id)).toBe("settled");
        expect(
            await database.db
                .select({
                    id: receiptParticipants.id,
                    name: receiptParticipants.name
                })
                .from(receiptParticipants)
                .orderBy(asc(receiptParticipants.position))
        ).toEqual([
            { id: after[0], name: "Samuel" },
            { id: after[1], name: "Lee" }
        ]);
        expect(
            await database.db
                .select({ personId: receiptAllocations.participantId })
                .from(receiptAllocations)
        ).toEqual([{ personId: null }, { personId: after[1] }]);
    });

    it("saves who is paid, replacing the last list, for this receipt only", async () => {
        const { cookie } = await addSignedInUser("alice");
        const id = await createWithPhoto(cookie);
        const other = await createWithPhoto(cookie);
        const people = [sam, { id: "kim", name: "Kim" }];
        const here = (await (
            await putSplit(cookie, id, { people, allocations: [] })
        ).json()) as { people: string[] };
        const there = (await (
            await putSplit(cookie, other, { people: [sam], allocations: [] })
        ).json()) as { people: string[] };

        // An id of the other receipt and one that does not exist are ignored
        const first = await putPaid(cookie, id, {
            paid: [here.people[0], there.people[0], "nobody"]
        });

        expect(first.status).toBe(200);
        expect(await paidOf(id)).toEqual([true, false]);
        expect(await paidOf(other)).toEqual([false]);

        await putPaid(cookie, id, { paid: [here.people[1]] });

        expect(await paidOf(id)).toEqual([false, true]);
        const read = (await (await getSplit(cookie, id)).json()) as {
            people: { paid: boolean }[];
        };
        expect(read.people.map((person) => person.paid)).toEqual([false, true]);
    });

    it("keeps who is paid when the split is saved again", async () => {
        const { cookie } = await addSignedInUser("alice");
        const id = await createWithPhoto(cookie);
        const saved = (await (
            await putSplit(cookie, id, {
                people: [sam, { id: "kim", name: "Kim" }],
                allocations: []
            })
        ).json()) as { people: string[] };
        await putPaid(cookie, id, { paid: [saved.people[0]] });

        // Sam comes back with their id, Kim is left out and Lee is new
        await putSplit(cookie, id, {
            people: [{ id: saved.people[0], name: "Samuel" }, { name: "Lee" }],
            allocations: []
        });

        expect(await paidOf(id)).toEqual([true, false]);
    });

    it.each([
        [
            "a name twice, in any case",
            { people: [{ name: "Sam" }, { name: " sam " }], allocations: [] }
        ],
        ["the owner's name", { people: [{ name: "You" }], allocations: [] }],
        [
            "a line over 100%",
            {
                people: [],
                allocations: [
                    { lineId: "line", personId: null, percent: 60 },
                    { lineId: "line", personId: null, percent: 41 }
                ]
            }
        ],
        [
            "a share of a person who was not sent",
            {
                people: [],
                allocations: [
                    { lineId: "line", personId: "nobody", percent: 1 }
                ]
            }
        ]
    ])(
        "answers 400 for %s, and keeps the saved split",
        async (_label, split) => {
            const { cookie } = await addSignedInUser("alice");
            const id = await createWithPhoto(cookie);
            await putSplit(cookie, id, {
                people: [sam],
                allocations: await evenly(id)
            });

            const res = await putSplit(cookie, id, split);

            expect(res.status).toBe(400);
            expect(
                await database.db.select().from(receiptAllocations)
            ).toHaveLength(8);
        }
    );

    it("answers 404 for another user's receipt", async () => {
        const alice = await addSignedInUser("alice");
        const bob = await addSignedInUser("bob");
        const id = await createWithPhoto(alice.cookie);
        const empty = { people: [], allocations: [] };

        expect((await getSplit(bob.cookie, id)).status).toBe(404);
        expect((await putSplit(bob.cookie, id, empty)).status).toBe(404);
        expect((await putPaid(bob.cookie, id, { paid: [] })).status).toBe(404);
    });
});

describe("receipt ownership", () => {
    it.each(["GET", "PUT", "DELETE"] as const)(
        "%s answers 404 for another user's receipt, and leaves it unchanged",
        async (method) => {
            const alice = await addSignedInUser("alice");
            const bob = await addSignedInUser("bob");
            const created = await create(alice.cookie, body, image);
            const { id } = (await created.json()) as { id: string };
            const before = await database.db.select().from(receipts);
            const linesBefore = await database.db.select().from(receiptLines);

            const res =
                method === "PUT"
                    ? await update(bob.cookie, id, { ...body, name: "Changed" })
                    : await fetch(`${baseUrl}/${id}`, {
                          method,
                          headers: { cookie: bob.cookie }
                      });

            expect(res.status).toBe(404);
            expect(await database.db.select().from(receipts)).toEqual(before);
            expect(await database.db.select().from(receiptLines)).toEqual(
                linesBefore
            );
            expect(storedFiles()).toEqual([`${id}.jpg`]);
            const photo = await getImage(alice.cookie, id);
            expect(Buffer.from(await photo.arrayBuffer()).equals(image)).toBe(
                true
            );
        }
    );
});

describe("POST /scan", () => {
    const scanned: ScannedReceipt = {
        merchant: "Cafe",
        date: "2026-04-12",
        items: [{ description: "Coffee", priceCents: 325 }],
        adjustments: [{ name: "Tax", amountCents: 27 }],
        totalCents: 352
    };

    function postScan(
        cookie: string | undefined,
        body: Buffer,
        contentType = "image/jpeg"
    ): Promise<Response> {
        return fetch(`${baseUrl}/scan`, {
            method: "POST",
            headers: {
                "content-type": contentType,
                ...(cookie ? { cookie } : {})
            },
            body: new Uint8Array(body)
        });
    }

    it("answers 404 as JSON for a path no router handles", async () => {
        const res = await fetch(`${baseUrl}/../nothing`, { method: "POST" });

        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: "Not found" });
    });

    it("answers 401 without a session", async () => {
        expect((await postScan(undefined, image)).status).toBe(401);
        expect(scan).not.toHaveBeenCalled();
    });

    it("hands the image to the scanner and answers what it read", async () => {
        const { cookie } = await addSignedInUser("alice");
        scan.mockResolvedValue(scanned);

        const res = await postScan(cookie, image);

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual(scanned);
        expect(scan.mock.calls[0][0].equals(image)).toBe(true);
    });

    it.each([
        [
            "unsupported content type",
            Buffer.from("not an image"),
            "text/plain",
            415
        ],
        [
            "malformed image",
            Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
            "image/jpeg",
            422
        ],
        [
            "image over 5 MB",
            Buffer.alloc(5 * 1024 * 1024 + 1),
            "image/jpeg",
            413
        ]
    ])(
        "rejects %s before scanning",
        async (_label, body, contentType, status) => {
            const { cookie } = await addSignedInUser("alice");

            const res = await postScan(cookie, body, contentType);

            expect(res.status).toBe(status);
            expect(await res.json()).toEqual({ error: expect.any(String) });
            expect(scan).not.toHaveBeenCalled();
        }
    );

    it("rejects oversized pixel dimensions before handing the image to the scanner", async () => {
        const { cookie } = await addSignedInUser("alice");
        // Change the JPEG frame dimensions without allocating a huge decoded image.
        const oversized = Buffer.from(image);
        const frame = oversized.indexOf(Buffer.from([0xff, 0xc0]));
        expect(frame).toBeGreaterThan(0);
        oversized.writeUInt16BE(10_000, frame + 5);
        oversized.writeUInt16BE(10_000, frame + 7);
        scan.mockResolvedValue(scanned);

        const res = await postScan(cookie, oversized);

        expect(res.status).toBe(422);
        expect(scan).not.toHaveBeenCalled();
    });

    describe("while a scan is running", () => {
        it.each([
            ["same user", false, 429],
            ["another user", true, 503]
        ])(
            "rejects a concurrent scan from the %s",
            async (_label, otherUser, status) => {
                const { cookie } = await addSignedInUser("alice");
                const secondCookie = otherUser
                    ? (await addSignedInUser("bob")).cookie
                    : cookie;
                let finish!: () => void;
                scan.mockReturnValueOnce(
                    new Promise((resolve) => {
                        finish = () => resolve(scanned);
                    })
                );
                const first = postScan(cookie, image);

                try {
                    await vi.waitFor(() =>
                        expect(scan).toHaveBeenCalledTimes(1)
                    );
                    const second = await postScan(secondCookie, image);

                    expect(second.status).toBe(status);
                    expect(scan).toHaveBeenCalledTimes(1);
                } finally {
                    finish();
                    await first;
                }
            }
        );

        it("stops the scan and takes the next one when the person leaves", async () => {
            const { cookie } = await addSignedInUser("alice");
            const errorLog = vi
                .spyOn(console, "error")
                .mockImplementation(() => undefined);
            // A scan that only ends when it is stopped
            scan.mockImplementationOnce(
                (_image, signal) =>
                    new Promise((_resolve, reject) =>
                        signal?.addEventListener("abort", () =>
                            reject(new Error("stopped"))
                        )
                    )
            );
            const left = new AbortController();
            const first = fetch(`${baseUrl}/scan`, {
                method: "POST",
                headers: { "content-type": "image/jpeg", cookie },
                body: new Uint8Array(image),
                signal: left.signal
            });
            await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(1));

            left.abort();
            await expect(first).rejects.toThrow();

            await vi.waitFor(() =>
                expect(scan.mock.calls[0][1]?.aborted).toBe(true)
            );
            scan.mockResolvedValueOnce(scanned);
            expect((await postScan(cookie, image)).status).toBe(200);
            // The scan that was stopped is not a failure to report
            expect(errorLog).not.toHaveBeenCalled();
        });

        it.each([
            ["completion", false, 200],
            ["failure", true, 502]
        ])(
            "releases scan capacity after %s",
            async (_label, failed, status) => {
                const { cookie } = await addSignedInUser("alice");
                vi.spyOn(console, "error").mockImplementation(() => undefined);
                if (failed) {
                    scan.mockRejectedValueOnce(
                        new ScanError("down", "unavailable")
                    );
                } else {
                    scan.mockResolvedValueOnce(scanned);
                }

                const first = await postScan(cookie, image);

                expect(first.status).toBe(status);
                expect(await first.json()).toEqual(
                    failed
                        ? {
                              error: "Receipt scanning isn't available right now"
                          }
                        : scanned
                );
                scan.mockResolvedValueOnce(scanned);
                expect((await postScan(cookie, image)).status).toBe(200);
                expect(scan).toHaveBeenCalledTimes(2);
            }
        );
    });

    it("answers 422 when no items could be read", async () => {
        const { cookie } = await addSignedInUser("alice");
        scan.mockRejectedValue(new ScanError("no items", "unreadable"));

        const res = await postScan(cookie, image);

        expect(res.status).toBe(422);
    });
});
