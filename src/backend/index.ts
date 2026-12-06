import express from "express";
import fs from "fs";
import path from "path";
import { scheduleCleanup } from "./auth/cleanup";
import { createAuthRouter } from "./auth/routes";
import { apiErrorHandler, apiNotFound } from "./core/api-errors";
import { databaseLocation, openDatabase } from "./core/database";
import { createMailer } from "./core/mailer";
import { createReceiptsRouter } from "./receipts/routes";
import { createReceiptScanner } from "./receipts/scanner";

const app = express();

const ROOT = path.resolve(__dirname, "../..");

/*
 * Loads variables from .env into process.env. Variables that are already set win, and a
 * container has none of the file, as its settings come from the environment
 */
const ENV_FILE = path.join(ROOT, ".env");
if (fs.existsSync(ENV_FILE)) {
    process.loadEnvFile(ENV_FILE);
    console.log("[init] Loaded environment from .env");
}

const PORT = Number(process.env.PORT) || 3000;
const STATIC_DIR = path.join(ROOT, "dist/static");
const WEB_DIR = path.join(ROOT, "dist/frontend");
// Where uploaded files are kept, created when the first one is saved
const MEDIA_DIR = path.join(ROOT, "data/media");

async function main(): Promise<void> {
    const location = databaseLocation(ROOT);
    console.log(
        process.env.DATABASE_URL
            ? "[init] Connecting to the database and running migrations..."
            : `[init] DATABASE_URL is not set, using a local database in ${location}`
    );
    // If a migration fails, this throws and stops the server
    const { db } = await openDatabase(location);
    console.log("[init] Database ready");

    await scheduleCleanup(db);
    console.log("[init] Scheduled cleanup of expired sessions and reset links");

    const mailer = createMailer();

    // The server still starts without these, but emails will not be sent
    if (mailer.enabled) {
        console.log("[init] Mailgun configured");
    } else {
        console.warn(
            "[init] WARNING: MAILGUN_API_KEY, MAILGUN_DOMAIN or MAIL_FROM is not set"
        );
    }

    const scanner = createReceiptScanner();

    app.use(express.json());

    app.use("/api/auth", createAuthRouter(db, mailer));
    app.use("/api/receipts", createReceiptsRouter(db, scanner, MEDIA_DIR));
    app.use("/api", apiNotFound);
    app.use("/api", apiErrorHandler);

    // Allows static files (images, fonts, icons) to be fetched under root
    app.use(express.static(STATIC_DIR));

    // This is needed because angular needs to see js and css files under root
    app.use(express.static(WEB_DIR));

    // Fallback, any path not defined is routed here
    app.get("/{*path}", (req, res, next) => {
        // If path has extension, it is assumed to be a file. if not found, skip it and 404
        if (path.extname(req.path)) {
            return next();
        }

        res.sendFile(path.join(WEB_DIR, "index.html"));
    });

    app.listen(PORT, () => {
        console.log(`[init] Server listening on http://localhost:${PORT}`);
    });
}

main().catch((error) => {
    console.error("[init] Could not start the server:", error);
    process.exit(1);
});
