import express from "express";
import { Server } from "http";
import { AddressInfo } from "net";
import { sessions, users } from "../auth/models";
import { AppDatabase, openDatabase } from "../core/database";
import { createToken, hashToken } from "../core/token";
import { ReceiptStatus, receiptParticipants, receipts } from "./models";
import { createReceiptsRouter } from "./routes";

let database: AppDatabase;
let server: Server;
let baseUrl: string;

beforeEach(async () => {
    database = openDatabase(":memory:");

    const app = express();
    app.use("/api/receipts", createReceiptsRouter(database.db));

    // Port 0 lets the system pick a free port
    server = await new Promise<Server>((resolve) => {
        const listening = app.listen(0, () => resolve(listening));
    });
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://localhost:${port}/api/receipts`;
});

afterEach(async () => {
    // Fetch keeps connections open, which would make close wait for them
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    database.sqlite.close();
});

function list(cookie?: string): Promise<Response> {
    return fetch(baseUrl, { headers: cookie ? { cookie } : {} });
}

// Adds a user with a live session, returns the user id and the Cookie header
function addSignedInUser(username: string): { id: string; cookie: string } {
    const [user] = database.db
        .insert(users)
        .values({
            username,
            email: `${username}@test.dev`,
            password: "unused"
        })
        .returning({ id: users.id })
        .all();

    const token = createToken();
    database.db
        .insert(sessions)
        .values({
            tokenHash: hashToken(token),
            userId: user.id,
            expiresAt: new Date(Date.now() + 60_000)
        })
        .run();
    return { id: user.id, cookie: `session=${token}` };
}

// Adds a receipt with a participant row for each person besides the owner
function addReceipt(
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
): string {
    const [receipt] = database.db
        .insert(receipts)
        .values({
            ownerId,
            name,
            receiptDate: "2026-04-12",
            status,
            updatedAt,
            totalCents: 1234
        })
        .returning({ id: receipts.id })
        .all();

    if (others > 0) {
        database.db
            .insert(receiptParticipants)
            .values(
                Array.from({ length: others }, (_, i) => ({
                    receiptId: receipt.id,
                    name: `Person ${i + 1}`
                }))
            )
            .run();
    }
    return receipt.id;
}

describe("GET /", () => {
    it("answers 401 without a session", async () => {
        expect((await list()).status).toBe(401);
    });

    it("answers an empty list when the user has no receipts", async () => {
        const { cookie } = addSignedInUser("alice");

        const res = await list(cookie);

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual([]);
    });

    it("lists only the receipts the user created", async () => {
        const alice = addSignedInUser("alice");
        const bob = addSignedInUser("bob");
        addReceipt(alice.id, "Alice's own");
        addReceipt(bob.id, "Bob's", { others: 1 });

        const res = await list(alice.cookie);
        const names = ((await res.json()) as { name: string }[]).map(
            (receipt) => receipt.name
        );

        expect(names).toEqual(["Alice's own"]);
    });

    it("counts only the owner on a receipt with no other people", async () => {
        const alice = addSignedInUser("alice");
        addReceipt(alice.id, "Solo");

        const res = await list(alice.cookie);

        expect(await res.json()).toMatchObject([{ name: "Solo", people: 1 }]);
    });

    it("counts the people on a receipt, the owner included", async () => {
        const alice = addSignedInUser("alice");
        addReceipt(alice.id, "Cabin", { status: "ready", others: 3 });

        const res = await list(alice.cookie);

        expect(await res.json()).toMatchObject([
            { name: "Cabin", people: 4, totalCents: 1234 }
        ]);
    });

    it("lists the most recently edited receipt first", async () => {
        const alice = addSignedInUser("alice");
        addReceipt(alice.id, "Old", { updatedAt: new Date(2026, 0, 1) });
        addReceipt(alice.id, "New", { updatedAt: new Date(2026, 5, 1) });
        addReceipt(alice.id, "Middle", { updatedAt: new Date(2026, 2, 1) });

        const res = await list(alice.cookie);
        const names = ((await res.json()) as { name: string }[]).map(
            (receipt) => receipt.name
        );

        expect(names).toEqual(["New", "Middle", "Old"]);
    });
});
