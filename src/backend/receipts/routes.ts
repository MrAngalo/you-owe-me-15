import { count, desc, eq } from "drizzle-orm";
import { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { Router } from "express";
import { createRequireSession } from "../auth/middleware";
import * as schema from "../core/models";
import { receiptParticipants, receipts } from "./models";

export function createReceiptsRouter(
    db: BetterSQLite3Database<typeof schema>
): Router {
    const router = Router();
    router.use(createRequireSession(db));

    // Every receipt the signed-in user created, most recently edited first
    router.get("/", (req, res) => {
        const rows = db
            .select({
                id: receipts.id,
                name: receipts.name,
                totalCents: receipts.totalCents,
                status: receipts.status,
                version: receipts.version,
                createdAt: receipts.createdAt,
                updatedAt: receipts.updatedAt,
                finalizedAt: receipts.finalizedAt,
                settledAt: receipts.settledAt,
                others: count(receiptParticipants.id)
            })
            .from(receipts)
            .leftJoin(
                receiptParticipants,
                eq(receiptParticipants.receiptId, receipts.id)
            )
            .where(eq(receipts.ownerId, req.userId!))
            .groupBy(receipts.id)
            .orderBy(desc(receipts.updatedAt))
            .all();

        // The owner is on every receipt, and has no participant row
        res.json(
            rows.map(({ others, ...receipt }) => ({
                ...receipt,
                people: others + 1
            }))
        );
    });

    return router;
}
