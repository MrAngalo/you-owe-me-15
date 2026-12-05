import { randomUUID } from "crypto";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { users } from "../auth/models";

/*
 * Draft: still being edited
 * Ready: the whole total is allocated
 * Finalized: claims are locked
 * Settled: every repayment is recorded
 */
export const RECEIPT_STATUSES = [
    "draft",
    "ready",
    "finalized",
    "settled"
] as const;

export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

export const receipts = sqliteTable(
    "receipts",
    {
        id: text("id")
            .primaryKey()
            .$defaultFn(() => randomUUID()),
        ownerId: text("owner_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        // The merchant
        name: text("name").notNull(),
        // The day on the receipt, as YYYY-MM-DD
        receiptDate: text("receipt_date").notNull(),
        // Money is kept as integer cents, so sums never drift
        totalCents: integer("total_cents").notNull().default(0),
        status: text("status", { enum: RECEIPT_STATUSES })
            .notNull()
            .default("draft"),
        // The photo of the receipt, relative to the media folder. Null when none was attached
        imagePath: text("image_path"),
        // Counts the edits, a finalized receipt keeps the version its claims were locked at
        version: integer("version").notNull().default(1),
        createdAt: integer("created_at", { mode: "timestamp" })
            .notNull()
            .$defaultFn(() => new Date()),
        updatedAt: integer("updated_at", { mode: "timestamp" })
            .notNull()
            .$defaultFn(() => new Date()),
        finalizedAt: integer("finalized_at", { mode: "timestamp" }),
        settledAt: integer("settled_at", { mode: "timestamp" })
    },
    (table) => [index("receipts_owner_id_idx").on(table.ownerId)]
);

/*
 * The other people a receipt is split between. Only the owner breaks the receipt down,
 * and the owner is the receipt's own owner, so there is no row for them
 */
export const receiptParticipants = sqliteTable(
    "receipt_participants",
    {
        id: text("id")
            .primaryKey()
            .$defaultFn(() => randomUUID()),
        receiptId: text("receipt_id")
            .notNull()
            .references(() => receipts.id, { onDelete: "cascade" }),
        name: text("name").notNull()
    },
    // Participants are listed and counted by receipt
    (table) => [
        index("receipt_participants_receipt_id_idx").on(table.receiptId)
    ]
);

/*
 * One line of a receipt, with what it costs in total. Tax, tip, fees and discounts are
 * lines flagged as adjustments, and a discount is negative
 */
export const receiptLines = sqliteTable(
    "receipt_lines",
    {
        id: text("id")
            .primaryKey()
            .$defaultFn(() => randomUUID()),
        receiptId: text("receipt_id")
            .notNull()
            .references(() => receipts.id, { onDelete: "cascade" }),
        // Lines are shown in the order they were entered
        position: integer("position").notNull(),
        description: text("description").notNull(),
        totalCents: integer("total_cents").notNull(),
        isAdjustment: integer("is_adjustment", { mode: "boolean" })
            .notNull()
            .default(false)
    },
    (table) => [index("receipt_lines_receipt_id_idx").on(table.receiptId)]
);
