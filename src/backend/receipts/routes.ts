import { randomUUID } from "crypto";
import { and, asc, count, desc, eq, inArray } from "drizzle-orm";
import { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import express, { Request, RequestHandler, Response, Router } from "express";
import fs from "fs";
import { imageSize } from "image-size";
import multer from "multer";
import path from "path";
import { createRequireSession } from "../auth/middleware";
import * as schema from "../core/models";
import {
    ReceiptStatus,
    receiptAllocations,
    receiptLines,
    receiptParticipants,
    receipts
} from "./models";
import { receiptBody, splitBody } from "./schemas";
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
    // Items first, then adjustments, in the order they were entered
    lines: { description: string; totalCents: number; isAdjustment: boolean }[];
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
    const body = receiptBody.safeParse(payload);
    if (!body.success) {
        res.status(400).json({ error: body.error.issues[0].message });
        return null;
    }
    const { name, receiptDate, items, adjustments, status } = body.data;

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
    const totalCents = lines.reduce((sum, line) => sum + line.totalCents, 0);
    if (totalCents < 0) {
        res.status(400).json({
            error: "The receipt total cannot be negative"
        });
        return null;
    }
    return { name, receiptDate, lines, totalCents, status };
}

export function createReceiptsRouter(
    db: BetterSQLite3Database<typeof schema>,
    scanner: ReceiptScanner,
    mediaDir: string
): Router {
    const router = Router();
    router.use(createRequireSession(db));

    /*
     * The model reads one receipt at a time, a second would only slow down both. The id of the
     * user whose scan is running, null when none is
     */
    let scanningUserId: string | null = null;

    // Every receipt the signed-in user created, most recently edited first
    router.get("/", (req, res) => {
        const rows = db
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
     * Creates a draft receipt with its lines, and keeps the photo of it. The form is multipart: a
     * receipt field holding the JSON, and the image file, which is required. Answers the id of the
     * new receipt
     */
    router.post("/", receiptForm, (req, res) => {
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
            db.transaction((tx) => {
                tx.insert(receipts)
                    .values({
                        id: receiptId,
                        ownerId: userId,
                        name,
                        receiptDate,
                        totalCents,
                        imagePath
                    })
                    .run();

                tx.insert(receiptLines)
                    .values(
                        lines.map((line, position) => ({
                            ...line,
                            receiptId,
                            position
                        }))
                    )
                    .run();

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
     * receipt is created and stays with it. The latest save replaces any earlier edit. The lines
     * are replaced, so the split of the receipt is cleared
     */
    router.put("/:id", receiptForm, (req: Request<{ id: string }>, res) => {
        const form = readReceipt(req, res);
        if (!form) {
            return;
        }
        const { name, receiptDate, lines, totalCents, status } = form;
        const receiptId = req.params.id;

        const [existing] = db
            .select({ id: receipts.id })
            .from(receipts)
            .where(
                and(
                    eq(receipts.id, receiptId),
                    eq(receipts.ownerId, req.userId!)
                )
            )
            .all();
        if (!existing) {
            res.status(404).json({ error: "Not found" });
            return;
        }

        db.transaction((tx) => {
            tx.update(receipts)
                .set({
                    name,
                    receiptDate,
                    totalCents,
                    status,
                    updatedAt: new Date()
                })
                .where(eq(receipts.id, receiptId))
                .run();

            tx.delete(receiptLines)
                .where(eq(receiptLines.receiptId, receiptId))
                .run();
            tx.insert(receiptLines)
                .values(
                    lines.map((line, position) => ({
                        ...line,
                        receiptId,
                        position
                    }))
                )
                .run();
        });
        res.json({ id: receiptId });
    });

    /*
     * Deletes a receipt the signed-in user created, with its lines and its photo. The cascade only
     * removes the rows, so the file goes in the same transaction, last, so a file that cannot be
     * removed keeps the receipt
     */
    router.delete("/:id", (req, res) => {
        const [receipt] = db
            .select({ imagePath: receipts.imagePath })
            .from(receipts)
            .where(
                and(
                    eq(receipts.id, req.params.id),
                    eq(receipts.ownerId, req.userId!)
                )
            )
            .all();
        if (!receipt) {
            res.status(404).json({ error: "Not found" });
            return;
        }

        db.transaction((tx) => {
            tx.delete(receipts).where(eq(receipts.id, req.params.id)).run();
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
    router.get("/:id", (req, res) => {
        const [receipt] = db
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
            )
            .all();

        if (!receipt) {
            res.status(404).json({ error: "Not found" });
            return;
        }

        const lines = db
            .select({
                description: receiptLines.description,
                totalCents: receiptLines.totalCents,
                isAdjustment: receiptLines.isAdjustment
            })
            .from(receiptLines)
            .where(eq(receiptLines.receiptId, receipt.id))
            .orderBy(asc(receiptLines.position))
            .all();

        res.json({
            id: receipt.id,
            name: receipt.name,
            receiptDate: receipt.receiptDate,
            status: receipt.status,
            items: lines
                .filter((line) => !line.isAdjustment)
                .map((line) => ({
                    description: line.description,
                    priceCents: line.totalCents
                })),
            adjustments: lines
                .filter((line) => line.isAdjustment)
                .map((line) => ({
                    name: line.description,
                    amountCents: line.totalCents
                })),
            hasImage: receipt.imagePath !== null
        });
    });

    /*
     * What the owner has split a receipt into: the other people, and what each person pays of
     * each line. A line is named by its position, and a person by their place in the list, null
     * for the owner, so the page can send the same shape back
     */
    router.get("/:id/split", (req, res) => {
        const [receipt] = db
            .select({ id: receipts.id })
            .from(receipts)
            .where(
                and(
                    eq(receipts.id, req.params.id),
                    eq(receipts.ownerId, req.userId!)
                )
            )
            .all();
        if (!receipt) {
            res.status(404).json({ error: "Not found" });
            return;
        }

        const people = db
            .select({
                id: receiptParticipants.id,
                name: receiptParticipants.name
            })
            .from(receiptParticipants)
            .where(eq(receiptParticipants.receiptId, receipt.id))
            .orderBy(asc(receiptParticipants.position))
            .all();
        const rows = db
            .select({
                line: receiptLines.position,
                participantId: receiptAllocations.participantId,
                percent: receiptAllocations.percent
            })
            .from(receiptAllocations)
            .innerJoin(
                receiptLines,
                eq(receiptLines.id, receiptAllocations.lineId)
            )
            .where(eq(receiptLines.receiptId, receipt.id))
            .orderBy(asc(receiptLines.position))
            .all();

        res.json({
            people: people.map(({ name }) => ({ name })),
            allocations: rows.map(({ line, participantId, percent }) => ({
                line,
                person:
                    participantId === null
                        ? null
                        : people.findIndex(({ id }) => id === participantId),
                percent
            }))
        });
    });

    /*
     * Replaces the split of a receipt the signed-in user created, the latest save wins. The
     * status of the receipt is left alone
     */
    router.put("/:id/split", (req: Request<{ id: string }>, res) => {
        const body = splitBody.safeParse(req.body);
        if (!body.success) {
            res.status(400).json({ error: body.error.issues[0].message });
            return;
        }
        const { people, allocations } = body.data;
        const receiptId = req.params.id;

        const [receipt] = db
            .select({ id: receipts.id })
            .from(receipts)
            .where(
                and(
                    eq(receipts.id, receiptId),
                    eq(receipts.ownerId, req.userId!)
                )
            )
            .all();
        if (!receipt) {
            res.status(404).json({ error: "Not found" });
            return;
        }

        const lines = db
            .select({ id: receiptLines.id })
            .from(receiptLines)
            .where(eq(receiptLines.receiptId, receiptId))
            .orderBy(asc(receiptLines.position))
            .all();
        if (allocations.some(({ line }) => line >= lines.length)) {
            res.status(400).json({ error: "Allocations are invalid" });
            return;
        }

        const participantIds = people.map(() => randomUUID());

        db.transaction((tx) => {
            tx.delete(receiptParticipants)
                .where(eq(receiptParticipants.receiptId, receiptId))
                .run();
            // The owner has no participant to cascade from, so every allocation of the lines goes
            tx.delete(receiptAllocations)
                .where(
                    inArray(
                        receiptAllocations.lineId,
                        lines.map((line) => line.id)
                    )
                )
                .run();
            if (people.length > 0) {
                tx.insert(receiptParticipants)
                    .values(
                        people.map(({ name }, position) => ({
                            id: participantIds[position],
                            receiptId,
                            position,
                            name
                        }))
                    )
                    .run();
            }
            if (allocations.length > 0) {
                tx.insert(receiptAllocations)
                    .values(
                        allocations.map(({ line, person, percent }) => ({
                            lineId: lines[line].id,
                            participantId:
                                person === null ? null : participantIds[person],
                            percent
                        }))
                    )
                    .run();
            }
            tx.update(receipts)
                .set({ updatedAt: new Date() })
                .where(eq(receipts.id, receiptId))
                .run();
        });
        res.json({ id: receiptId });
    });

    /*
     * The photo of a receipt the signed-in user created. Photos are only served here, never as
     * static files, so nobody else can read them. Deleting a receipt must also remove its file,
     * the cascade only removes the rows
     */
    router.get("/:id/image", (req, res) => {
        const [receipt] = db
            .select({ imagePath: receipts.imagePath })
            .from(receipts)
            .where(
                and(
                    eq(receipts.id, req.params.id),
                    eq(receipts.ownerId, req.userId!)
                )
            )
            .all();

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
