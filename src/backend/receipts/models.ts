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
        createdAt: integer("created_at", { mode: "timestamp" })
            .notNull()
            .$defaultFn(() => new Date()),
        updatedAt: integer("updated_at", { mode: "timestamp" })
            .notNull()
            .$defaultFn(() => new Date())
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
        // People are shown in the order they were added
        position: integer("position").notNull().default(0),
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

/*
 * How much of a line one person pays, in whole percents: 100 is the whole line, 25 a quarter.
 * A line with no rows is not allocated, and it is fully allocated when its rows add up to 100.
 * A null participant is the owner. Editing a receipt replaces its lines, which removes these
 */
export const receiptAllocations = sqliteTable(
    "receipt_allocations",
    {
        id: text("id")
            .primaryKey()
            .$defaultFn(() => randomUUID()),
        lineId: text("line_id")
            .notNull()
            .references(() => receiptLines.id, { onDelete: "cascade" }),
        participantId: text("participant_id").references(
            () => receiptParticipants.id,
            { onDelete: "cascade" }
        ),
        percent: integer("percent").notNull()
    },
    (table) => [index("receipt_allocations_line_id_idx").on(table.lineId)]
);
