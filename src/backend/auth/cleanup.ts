import { lte } from "drizzle-orm";
import { Database } from "../core/database";
import { passwordResets, sessions } from "./models";

const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

// Expired sessions and reset links are never valid again, so they are safe to delete
async function deleteExpired(db: Database): Promise<void> {
    const now = new Date();
    await db.delete(sessions).where(lte(sessions.expiresAt, now));
    await db.delete(passwordResets).where(lte(passwordResets.expiresAt, now));
}

// Any errors would crash the server, so warn instead
async function tryDeleteExpired(db: Database): Promise<void> {
    try {
        await deleteExpired(db);
    } catch (error) {
        console.warn(
            `[clean] WARNING: Could not delete expired rows: ${error instanceof Error ? error.message : error}`
        );
    }
}

// Runs once now, then every hour while the server is up
export async function scheduleCleanup(db: Database): Promise<void> {
    await tryDeleteExpired(db);
    // Unref'd so the timer alone does not keep the process running
    setInterval(() => tryDeleteExpired(db), CLEANUP_INTERVAL_MS).unref();
}
