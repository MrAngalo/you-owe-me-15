import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import {
    boolean,
    index,
    pgTable,
    text,
    timestamp,
    uniqueIndex
} from "drizzle-orm/pg-core";

export const users = pgTable(
    "users",
    {
        id: text("id")
            .primaryKey()
            .$defaultFn(() => randomUUID()),
        username: text("username").notNull(),
        email: text("email").notNull().unique(),
        // Uses bcrypt to store passwords
        password: text("password").notNull(),
        superuser: boolean("superuser").notNull().default(false)
    },
    // Usernames are unique without regard to case, so "Ann" and "ann" cannot both exist
    (table) => [
        uniqueIndex("users_username_lower_idx").on(
            sql`lower(${table.username})`
        )
    ]
);

export const sessions = pgTable(
    "sessions",
    {
        tokenHash: text("token_hash").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        createdAt: timestamp("created_at", { withTimezone: true })
            .notNull()
            .$defaultFn(() => new Date()),
        expiresAt: timestamp("expires_at", { withTimezone: true }).notNull()
    },
    // Sessions are deleted by user and by expiry, these avoid scanning the whole table
    (table) => [
        index("sessions_user_id_idx").on(table.userId),
        index("sessions_expires_at_idx").on(table.expiresAt)
    ]
);

// Tokens from reset password emails. Only the hash is stored, the raw token is in the link
export const passwordResets = pgTable(
    "password_resets",
    {
        tokenHash: text("token_hash").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        createdAt: timestamp("created_at", { withTimezone: true })
            .notNull()
            .$defaultFn(() => new Date()),
        expiresAt: timestamp("expires_at", { withTimezone: true }).notNull()
    },
    // Resets are deleted by user and by expiry, these avoid scanning the whole table
    (table) => [
        index("password_resets_user_id_idx").on(table.userId),
        index("password_resets_expires_at_idx").on(table.expiresAt)
    ]
);
