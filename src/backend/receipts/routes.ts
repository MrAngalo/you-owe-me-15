import { count, desc, eq } from "drizzle-orm";
import { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { Router } from "express";
import { createRequireSession } from "../auth/middleware";
import * as schema from "../core/models";
import { receiptLines, receiptParticipants, receipts } from "./models";
import { createReceiptBody } from "./schemas";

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

    /*
     * Creates a draft receipt with its lines. Answers the id of the new receipt
     */
    router.post("/", (req, res) => {
        const body = createReceiptBody.safeParse(req.body ?? {});
        if (!body.success) {
            res.status(400).json({ error: body.error.issues[0].message });
            return;
        }
        const { name, receiptDate, items, adjustments } = body.data;
        const userId = req.userId!;

        const lines = [
            ...items.map((item) => ({
                description: item.description,
                totalCents: item.priceCents,
                isAdjustment: false
            })),
            ...adjustments.map((adjustment) => ({
                description: adjustment.name,
                totalCents: adjustment.amountCents,
                isAdjustment: true
            }))
        ];
        const totalCents = lines.reduce(
            (sum, line) => sum + line.totalCents,
            0
        );

        if (totalCents < 0) {
            res.status(400).json({
                error: "Discounts cannot be more than the receipt"
            });
            return;
        }

        const receiptId = db.transaction((tx) => {
            const [receipt] = tx
                .insert(receipts)
                .values({ ownerId: userId, name, receiptDate, totalCents })
                .returning({ id: receipts.id })
                .all();

            tx.insert(receiptLines)
                .values(
                    lines.map((line, position) => ({
                        ...line,
                        receiptId: receipt.id,
                        position
                    }))
                )
                .run();

            return receipt.id;
        });

        res.status(201).json({ id: receiptId });
    });

    return router;
}
