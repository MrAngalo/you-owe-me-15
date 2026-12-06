import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import fs from "fs";
import path from "path";
import { Pool } from "pg";
import * as schema from "./models";

const MIGRATIONS_DIR = path.resolve(__dirname, "../../../drizzle");

// What both drivers share, so the routes do not care which one runs underneath
export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface AppDatabase {
    db: Database;
    // Releases the connections, or the files of a local database
    close(): Promise<void>;
}

// Postgres error code for a unique constraint that a row would break
const UNIQUE_VIOLATION = "23505";

/*
 * The name of the unique index or constraint a failed write broke, or undefined when the error
 * is something else. Drizzle wraps the driver's error, so the cause is read too
 */
export function uniqueViolation(error: unknown): string | undefined {
    for (
        let current: unknown = error;
        current instanceof Error;
        current = current.cause
    ) {
        const { code, constraint } = current as {
            code?: unknown;
            constraint?: unknown;
        };
        if (code === UNIQUE_VIOLATION && typeof constraint === "string") {
            return constraint;
        }
    }
    return undefined;
}

// Closing twice is not an error, the second call waits for the first
function once(close: () => Promise<void>): () => Promise<void> {
    let closing: Promise<void> | undefined;
    return () => (closing ??= close());
}

// DATABASE_URL when set, otherwise the folder of the local database, which is inside the data folder
export function databaseLocation(root: string): string {
    return process.env.DATABASE_URL || path.join(root, "data/pgdata");
}

/*
 * Migrating takes most of the time of starting an in-memory database, so it is done once, and
 * every in-memory database starts from the snapshot of the result
 */
let memoryTemplate: Promise<Blob> | undefined;

function createMemoryTemplate(): Promise<Blob> {
    return (async () => {
        const template = new PGlite();
        await migratePglite(drizzlePglite(template), {
            migrationsFolder: MIGRATIONS_DIR
        });
        const snapshot = await template.dumpDataDir("none");
        await template.close();
        return snapshot;
    })();
}

/*
 * Every connection to the app database goes through here, so all of them get the same schema.
 * A postgres:// URL connects to that server. ":memory:" is a database that is gone when it is
 * closed. Any other value is the folder of a local database, created when it does not exist.
 * Pending migrations are applied, and the promise rejects if one fails
 */
export async function openDatabase(location: string): Promise<AppDatabase> {
    if (/^postgres(ql)?:\/\//.test(location)) {
        const pool = new Pool({ connectionString: location });
        // An idle connection that drops emits this, and without a listener it would crash the process
        pool.on("error", (error) => {
            console.warn(
                `[database] WARNING: Lost an idle connection: ${error.message}`
            );
        });
        const db = drizzlePg(pool, { schema });
        try {
            await migratePg(db, { migrationsFolder: MIGRATIONS_DIR });
        } catch (error) {
            await pool.end();
            throw error;
        }
        return { db, close: once(() => pool.end()) };
    }

    let local: PGlite;
    if (location === ":memory:") {
        memoryTemplate ??= createMemoryTemplate();
        local = new PGlite({ loadDataDir: await memoryTemplate });
    } else {
        fs.mkdirSync(location, { recursive: true });
        local = new PGlite(location);
    }
    const db = drizzlePglite(local, { schema });
    try {
        await migratePglite(db, { migrationsFolder: MIGRATIONS_DIR });
    } catch (error) {
        await local.close();
        throw error;
    }
    return { db, close: once(() => local.close()) };
}
