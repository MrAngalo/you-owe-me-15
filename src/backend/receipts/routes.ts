import { randomUUID } from "crypto";
import { and, asc, count, desc, eq, inArray } from "drizzle-orm";
import express, { Request, RequestHandler, Response, Router } from "express";
import fs from "fs";
import { imageSize } from "image-size";
import multer from "multer";
import path from "path";
import { createRequireSession } from "../auth/middleware";
import { Database } from "../core/database";
import { removeNul, removeNulFromBody } from "../core/text";
import {
    ReceiptStatus,
    receiptAllocations,
    receiptLines,
    receiptParticipants,
    receipts
} from "./models";
import { paidBody, receiptBody, splitBody } from "./schemas";
import { ReceiptScanner, ScanError } from "./scanner";

/*
 * The largest image the scan accepts. The form sends a JPEG of at most 1600 pixels a side, about
 * 1 MB. A low limit keeps what a request holds in memory small, as every request is read in full
 * before it can be turned away
 */
const MAX_SCAN_BYTES = 5 * 1024 * 1024;
const MAX_SCAN_PIXELS = 50_000_000;

/*
 * Reads only the header, so an image whose pixels would not fit in memory is turned away before
 * anything decodes it
 */
function hasSupportedHeader(image: Buffer, types: string[]): boolean {
    try {
        const { width, height, type } = imageSize(image);
        return (
            types.includes(type ?? "") &&
            width > 0 &&
            height > 0 &&
            width * height <= MAX_SCAN_PIXELS
        );
    } catch {
        return false;
    }
}

// The receipt form sends the receipt as a JSON text field, with the photo as an optional file
const readReceiptForm = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_SCAN_BYTES, files: 1, fields: 1 }
}).single("image");

// Multer's own errors are not safe to show as they are, so they are answered here
const receiptForm: RequestHandler = (req, res, next) => {
    readReceiptForm(req, res, (error?: unknown) => {
        if (!error) {
            next();
            return;
        }
        const tooLarge =
            error instanceof multer.MulterError &&
            error.code === "LIMIT_FILE_SIZE";
        res.status(400).json({
            error: tooLarge
                ? "The receipt image is too large"
                : "The receipt could not be read"
        });
    });
};

interface ReceiptForm {
    name: string;
    receiptDate: string;
    /*
     * Items first, then adjustments, in the order they were entered. The id is the one the
     * receipt had for the row, undefined for a new row
     */
    lines: {
        id: string | undefined;
        description: string;
        totalCents: number;
        isAdjustment: boolean;
    }[];
    totalCents: number;
    // Undefined when the form does not set it. Only an edit uses it
    status: ReceiptStatus | undefined;
}

/*
 * Reads the receipt form a create or an update sends. Answers 400 and returns null when the
 * receipt is not acceptable, so the caller only goes on with a form it can save
 */
function readReceipt(req: Request, res: Response): ReceiptForm | null {
    let payload: unknown;
    try {
        payload = JSON.parse(req.body?.receipt);
    } catch {
        res.status(400).json({ error: "The receipt could not be read" });
        return null;
    }
    const body = receiptBody.safeParse(removeNul(payload));
    if (!body.success) {
        res.status(400).json({ error: body.error.issues[0].message });
        return null;
    }
    const { name, receiptDate, items, adjustments, status } = body.data;

    const lines = [
        ...items.map((item) => ({
            id: item.id,
            description: item.description,
            totalCents: item.priceCents,
            isAdjustment: false
        })),
        ...adjustments.map((adjustment) => ({
            id: adjustment.id,
            description: adjustment.name,
            totalCents: adjustment.amountCents,
            isAdjustment: true
        }))
    ];
    const totalCents = lines.reduce((sum, line) => sum + line.totalCents, 0);
    if (totalCents < 0) {
        res.status(400).json({
            error: "The receipt total cannot be negative"
        });
        return null;
    }
    return { name, receiptDate, lines, totalCents, status };
}

/*
 * Locks the receipt of the owner until the transaction ends, so saves of one receipt run one after
 * the other. Postgres runs transactions side by side, and a save that reads what the receipt holds
 * to diff against it would otherwise miss what a save in between wrote. Answers false when the
 * owner has no such receipt. A read takes the "share" lock, which holds off saves but not other
 * reads, so reads of one receipt do not queue behind each other
 */
async function lockReceipt(
    tx: Database,
    receiptId: string,
    ownerId: string,
    mode: "update" | "share" = "update"
): Promise<boolean> {
    const locked = await tx
        .select({ id: receipts.id })
        .from(receipts)
        .where(and(eq(receipts.id, receiptId), eq(receipts.ownerId, ownerId)))
        .for(mode);
    return locked.length > 0;
}

export function createReceiptsRouter(
    db: Database,
    scanner: ReceiptScanner,
    mediaDir: string
): Router {
    const router = Router();
    router.use(createRequireSession(db));
    router.use(removeNulFromBody);
    // Postgres rejects a NUL in the id of the path, which a request can send as %00
    router.param("id", (req, _res, next, id: string) => {
        req.params.id = removeNul(id);
        next();
    });

    /*
     * The model reads one receipt at a time, a second would only slow down both. The id of the
     * user whose scan is running, null when none is
     */
    let scanningUserId: string | null = null;

    // Every receipt the signed-in user created, most recently edited first
    router.get("/", async (req, res) => {
        const rows = await db
            .select({
                id: receipts.id,
                name: receipts.name,
                totalCents: receipts.totalCents,
                status: receipts.status,
                createdAt: receipts.createdAt,
                updatedAt: receipts.updatedAt,
                others: count(receiptParticipants.id)
            })
            .from(receipts)
            .leftJoin(
                receiptParticipants,
                eq(receiptParticipants.receiptId, receipts.id)
            )
            .where(eq(receipts.ownerId, req.userId!))
            .groupBy(receipts.id)
            .orderBy(desc(receipts.updatedAt));

        // The owner is on every receipt, and has no participant row
        res.json(
            rows.map(({ others, ...receipt }) => ({
                ...receipt,
                people: others + 1
            }))
        );
    });

    /*
     * Creates a draft receipt with its lines, and keeps the photo of it. The form is multipart: a
     * receipt field holding the JSON, and the image file, which is required. Answers the id of the
     * new receipt
     */
    router.post("/", receiptForm, async (req, res) => {
        const form = readReceipt(req, res);
        if (!form) {
            return;
        }
        const { name, receiptDate, lines, totalCents } = form;
        const image = req.file?.buffer;
        if (!image) {
            res.status(400).json({ error: "A receipt photo is required" });
            return;
        }
        // Only creation keeps a photo, as the JPEG the form made for the scan.
        if (!hasSupportedHeader(image, ["jpg"])) {
            res.status(400).json({
                error: "That image cannot be read or is too large. Try a smaller JPEG."
            });
            return;
        }
        const userId = req.userId!;

        const receiptId = randomUUID();
        const imagePath = `receipts/${receiptId}.jpg`;
        try {
            await db.transaction(async (tx) => {
                await tx.insert(receipts).values({
                    id: receiptId,
                    ownerId: userId,
                    name,
                    receiptDate,
                    totalCents,
                    imagePath
                });

                await tx.insert(receiptLines).values(
                    // A new receipt has no rows to keep, so any id sent is ignored
                    lines.map((line, position) => ({
                        description: line.description,
                        totalCents: line.totalCents,
                        isAdjustment: line.isAdjustment,
                        receiptId,
                        position
                    }))
                );

                // Last, so a failed write rolls the receipt back
                const file = path.join(mediaDir, imagePath);
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(file, image);
            });
        } catch (error) {
            // The file may have been written before the commit failed
            fs.rmSync(path.join(mediaDir, imagePath), { force: true });
            throw error;
        }

        res.status(201).json({ id: receiptId });
    });

    /*
     * Replaces what a receipt the signed-in user created holds: the name, the date and every line.
     * The form is the same as the create form, but its photo is ignored. The photo is set when the
     * receipt is created and stays with it. The latest save replaces any earlier edit. A line
     * that comes with the id it had is updated, which keeps the split of it. A line without an id,
     * or with one the receipt does not have, is new, and a line that is left out is deleted with
     * its split. Answers the ids of the lines, in the order they were sent, items and adjustments
     * apart
     */
    router.put(
        "/:id",
        receiptForm,
        async (req: Request<{ id: string }>, res) => {
            const form = readReceipt(req, res);
            if (!form) {
                return;
            }
            const { name, receiptDate, lines, totalCents, status } = form;
            const receiptId = req.params.id;

            const rows = await db.transaction(async (tx) => {
                if (!(await lockReceipt(tx, receiptId, req.userId!))) {
                    return null;
                }
                await tx
                    .update(receipts)
                    .set({
                        name,
                        receiptDate,
                        totalCents,
                        status,
                        updatedAt: new Date()
                    })
                    .where(eq(receipts.id, receiptId));

                // What is left in this set when the lines are matched is what was deleted
                const removed = new Set(
                    (
                        await tx
                            .select({ id: receiptLines.id })
                            .from(receiptLines)
                            .where(eq(receiptLines.receiptId, receiptId))
                    ).map((line) => line.id)
                );
                const rows = lines.map((line, position) => {
                    // An id is kept once, a repeat of it is a new line
                    const kept =
                        line.id !== undefined && removed.delete(line.id);
                    return {
                        ...line,
                        id: kept ? line.id! : randomUUID(),
                        isNew: !kept,
                        position
                    };
                });

                if (removed.size > 0) {
                    await tx
                        .delete(receiptLines)
                        .where(inArray(receiptLines.id, [...removed]));
                }
                for (const row of rows.filter((row) => !row.isNew)) {
                    await tx
                        .update(receiptLines)
                        .set({
                            position: row.position,
                            description: row.description,
                            totalCents: row.totalCents,
                            isAdjustment: row.isAdjustment
                        })
                        .where(eq(receiptLines.id, row.id));
                }
                const added = rows.filter((row) => row.isNew);
                if (added.length > 0) {
                    await tx.insert(receiptLines).values(
                        added.map((row) => ({
                            id: row.id,
                            receiptId,
                            position: row.position,
                            description: row.description,
                            totalCents: row.totalCents,
                            isAdjustment: row.isAdjustment
                        }))
                    );
                }
                return rows;
            });
            if (!rows) {
                res.status(404).json({ error: "Not found" });
                return;
            }
            res.json({
                id: receiptId,
                items: rows
                    .filter((row) => !row.isAdjustment)
                    .map((row) => row.id),
                adjustments: rows
                    .filter((row) => row.isAdjustment)
                    .map((row) => row.id)
            });
        }
    );

    /*
     * Deletes a receipt the signed-in user created, with its lines and its photo. The cascade only
     * removes the rows, so the file goes in the same transaction, last, so a file that cannot be
     * removed keeps the receipt
     */
    router.delete("/:id", async (req, res) => {
        const [receipt] = await db
            .select({ imagePath: receipts.imagePath })
            .from(receipts)
            .where(
                and(
                    eq(receipts.id, req.params.id),
                    eq(receipts.ownerId, req.userId!)
                )
            );
        if (!receipt) {
            res.status(404).json({ error: "Not found" });
            return;
        }

        await db.transaction(async (tx) => {
            await tx.delete(receipts).where(eq(receipts.id, req.params.id));
            if (receipt.imagePath) {
                fs.rmSync(path.join(mediaDir, receipt.imagePath), {
                    force: true
                });
            }
        });
        res.status(204).end();
    });

    /*
     * One receipt the signed-in user created, as the receipt form holds it: the items and the
     * adjustments apart, each in the order they were entered. The photo is read from its own route
     */
    router.get("/:id", async (req, res) => {
        const [receipt] = await db
            .select({
                id: receipts.id,
                name: receipts.name,
                receiptDate: receipts.receiptDate,
                status: receipts.status,
                imagePath: receipts.imagePath
            })
            .from(receipts)
            .where(
                and(
                    eq(receipts.id, req.params.id),
                    eq(receipts.ownerId, req.userId!)
                )
            );

        if (!receipt) {
            res.status(404).json({ error: "Not found" });
            return;
        }

        const lines = await db
            .select({
                id: receiptLines.id,
                description: receiptLines.description,
                totalCents: receiptLines.totalCents,
                isAdjustment: receiptLines.isAdjustment
            })
            .from(receiptLines)
            .where(eq(receiptLines.receiptId, receipt.id))
            .orderBy(asc(receiptLines.position));

        res.json({
            id: receipt.id,
            name: receipt.name,
            receiptDate: receipt.receiptDate,
            status: receipt.status,
            items: lines
                .filter((line) => !line.isAdjustment)
                .map((line) => ({
                    id: line.id,
                    description: line.description,
                    priceCents: line.totalCents
                })),
            adjustments: lines
                .filter((line) => line.isAdjustment)
                .map((line) => ({
                    id: line.id,
                    name: line.description,
                    amountCents: line.totalCents
                })),
            hasImage: receipt.imagePath !== null
        });
    });

    /*
     * What the owner has split a receipt into: the other people with whether each is paid, and
     * what each person pays of each line. A line and a person are named by their ids, a person is
     * null for the owner, so the page can send the same shape back. The lines come with it, items
     * first and then the adjustments, so a page that sums the split up has the lines the shares
     * were read against. A save of the receipt is held off while this reads, so all of it is
     * from the same moment
     */
    router.get("/:id/split", async (req, res) => {
        const split = await db.transaction(async (tx) => {
            if (!(await lockReceipt(tx, req.params.id, req.userId!, "share"))) {
                return null;
            }
            const lines = await tx
                .select({
                    id: receiptLines.id,
                    name: receiptLines.description,
                    amountCents: receiptLines.totalCents
                })
                .from(receiptLines)
                .where(eq(receiptLines.receiptId, req.params.id))
                .orderBy(
                    asc(receiptLines.isAdjustment),
                    asc(receiptLines.position)
                );
            const people = await tx
                .select({
                    id: receiptParticipants.id,
                    name: receiptParticipants.name,
                    paid: receiptParticipants.paid
                })
                .from(receiptParticipants)
                .where(eq(receiptParticipants.receiptId, req.params.id))
                .orderBy(asc(receiptParticipants.position));
            const allocations = await tx
                .select({
                    lineId: receiptLines.id,
                    personId: receiptAllocations.participantId,
                    percent: receiptAllocations.percent
                })
                .from(receiptAllocations)
                .innerJoin(
                    receiptLines,
                    eq(receiptLines.id, receiptAllocations.lineId)
                )
                .where(eq(receiptLines.receiptId, req.params.id))
                .orderBy(asc(receiptLines.position));
            return { people, allocations, lines };
        });
        if (!split) {
            res.status(404).json({ error: "Not found" });
            return;
        }
        res.json(split);
    });

    /*
     * Replaces the split of a receipt the signed-in user created, the latest save wins. A person
     * who comes with the id they had is kept, one without an id, or with one the receipt does not
     * have, is new, and one who is left out is removed. A share of a line the receipt no longer
     * has is dropped. A new person can be sent with an id of the page's own, which their shares
     * name them by. Answers the ids of the people, in the order they were sent. The status of the
     * receipt is left alone
     */
    router.put("/:id/split", async (req: Request<{ id: string }>, res) => {
        const body = splitBody.safeParse(req.body);
        if (!body.success) {
            res.status(400).json({ error: body.error.issues[0].message });
            return;
        }
        const { people, allocations } = body.data;
        const receiptId = req.params.id;

        const ids = await db.transaction(async (tx) => {
            if (!(await lockReceipt(tx, receiptId, req.userId!))) {
                return null;
            }

            // Read once the receipt is locked, so a line deleted by a save in between is not named
            const lines = await tx
                .select({ id: receiptLines.id })
                .from(receiptLines)
                .where(eq(receiptLines.receiptId, receiptId));
            const lineIds = new Set(lines.map((line) => line.id));
            const shares = allocations.filter(({ lineId }) =>
                lineIds.has(lineId)
            );

            // What is left in this set when the people are matched is who was removed
            const removed = new Set(
                (
                    await tx
                        .select({ id: receiptParticipants.id })
                        .from(receiptParticipants)
                        .where(eq(receiptParticipants.receiptId, receiptId))
                ).map((person) => person.id)
            );
            const rows = people.map(({ id, name }, position) => {
                // An id is kept once, a repeat of it is a new person
                const kept = id !== undefined && removed.delete(id);
                return {
                    id: kept ? id : randomUUID(),
                    isNew: !kept,
                    position,
                    name
                };
            });

            // The id each person was sent with, to name the person their shares are for
            const sentIds = new Map(
                people.flatMap(({ id }, index) =>
                    id === undefined ? [] : [[id, rows[index].id] as const]
                )
            );

            // The owner has no participant to cascade from, so every allocation of the lines goes
            await tx
                .delete(receiptAllocations)
                .where(inArray(receiptAllocations.lineId, [...lineIds]));
            if (removed.size > 0) {
                await tx
                    .delete(receiptParticipants)
                    .where(inArray(receiptParticipants.id, [...removed]));
            }
            for (const row of rows.filter((row) => !row.isNew)) {
                await tx
                    .update(receiptParticipants)
                    .set({ position: row.position, name: row.name })
                    .where(eq(receiptParticipants.id, row.id));
            }
            const added = rows.filter((row) => row.isNew);
            if (added.length > 0) {
                await tx.insert(receiptParticipants).values(
                    added.map((row) => ({
                        id: row.id,
                        receiptId,
                        position: row.position,
                        name: row.name
                    }))
                );
            }
            if (shares.length > 0) {
                await tx.insert(receiptAllocations).values(
                    shares.map(({ lineId, personId, percent }) => ({
                        lineId,
                        participantId:
                            personId === null ? null : sentIds.get(personId)!,
                        percent
                    }))
                );
            }
            await tx
                .update(receipts)
                .set({ updatedAt: new Date() })
                .where(eq(receipts.id, receiptId));
            return rows.map((row) => row.id);
        });
        if (!ids) {
            res.status(404).json({ error: "Not found" });
            return;
        }
        res.json({ id: receiptId, people: ids });
    });

    /*
     * Replaces who is paid on a receipt the signed-in user created, the latest save wins. The ids
     * are the people who are paid, everyone else on the receipt is not. An id the receipt does not
     * have is ignored. The split and the status of the receipt are left alone
     */
    router.put("/:id/paid", async (req: Request<{ id: string }>, res) => {
        const body = paidBody.safeParse(req.body);
        if (!body.success) {
            res.status(400).json({ error: body.error.issues[0].message });
            return;
        }
        const { paid } = body.data;
        const receiptId = req.params.id;

        const found = await db.transaction(async (tx) => {
            if (!(await lockReceipt(tx, receiptId, req.userId!))) {
                return false;
            }
            await tx
                .update(receiptParticipants)
                .set({ paid: false })
                .where(eq(receiptParticipants.receiptId, receiptId));
            if (paid.length > 0) {
                await tx
                    .update(receiptParticipants)
                    .set({ paid: true })
                    .where(
                        and(
                            eq(receiptParticipants.receiptId, receiptId),
                            inArray(receiptParticipants.id, paid)
                        )
                    );
            }
            await tx
                .update(receipts)
                .set({ updatedAt: new Date() })
                .where(eq(receipts.id, receiptId));
            return true;
        });
        if (!found) {
            res.status(404).json({ error: "Not found" });
            return;
        }
        res.json({ id: receiptId });
    });

    /*
     * The photo of a receipt the signed-in user created. Photos are only served here, never as
     * static files, so nobody else can read them. Deleting a receipt must also remove its file,
     * the cascade only removes the rows
     */
    router.get("/:id/image", async (req, res) => {
        const [receipt] = await db
            .select({ imagePath: receipts.imagePath })
            .from(receipts)
            .where(
                and(
                    eq(receipts.id, req.params.id),
                    eq(receipts.ownerId, req.userId!)
                )
            );

        const notFound = () => res.status(404).json({ error: "Not found" });
        if (!receipt?.imagePath) {
            notFound();
            return;
        }
        res.sendFile(
            receipt.imagePath,
            { root: mediaDir, headers: { "Cache-Control": "no-store" } },
            (error) => {
                if (error && !res.headersSent) {
                    notFound();
                }
            }
        );
    });

    /*
     * Reads the receipt in the image that is the request body. Answers what the receipt form
     * is filled in with: merchant, date, items and adjustments. Nothing is saved
     */
    router.post(
        "/scan",
        express.raw({
            type: ["image/jpeg", "image/png", "image/webp"],
            limit: MAX_SCAN_BYTES
        }),
        async (req, res) => {
            // The parser leaves the body alone when the type is not one of those
            if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
                res.status(415).json({
                    error: "Send the receipt as a JPEG, PNG or WebP image"
                });
                return;
            }

            // The model never gets an image whose pixels would not fit in memory
            if (!hasSupportedHeader(req.body, ["jpg", "png", "webp"])) {
                res.status(422).json({
                    error: "That image cannot be read or is too large. Try a smaller JPEG, PNG or WebP."
                });
                return;
            }

            // This runs without waiting, so no other request gets in between the check and the claim
            if (scanningUserId === req.userId) {
                res.status(429).json({
                    error: "A scan is already running, wait for it to finish"
                });
                return;
            }
            if (scanningUserId !== null) {
                res.status(503).json({
                    error: "Scanning is busy right now, try again in a minute"
                });
                return;
            }
            scanningUserId = req.userId!;

            /*
             * When the person leaves before the answer, the read is stopped. The next scan is not
             * held up by a read nobody waits for
             */
            const left = new AbortController();
            res.on("close", () => {
                if (!res.writableFinished) {
                    left.abort();
                }
            });
            // The close event has already happened when the person left while the body was read
            if (res.destroyed) {
                left.abort();
            }

            try {
                res.json(await scanner.scan(req.body, left.signal));
            } catch (error) {
                if (left.signal.aborted) {
                    return;
                }
                if (error instanceof ScanError && error.kind === "unreadable") {
                    res.status(422).json({
                        error: "We couldn't read any items from that image"
                    });
                    return;
                }
                console.error("[receipts] Scan failed:", error);
                res.status(502).json({
                    error: "Receipt scanning isn't available right now"
                });
            } finally {
                scanningUserId = null;
            }
        }
    );

    return router;
}
