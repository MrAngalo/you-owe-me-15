import bcrypt from "bcryptjs";
import fs from "fs";
import path from "path";
import { createInterface } from "readline/promises";
import { users } from "../auth/models";
import { databaseLocation, openDatabase } from "../core/database";

const ROOT = path.resolve(__dirname, "../../..");

// A container has no .env, its settings come from the environment
const ENV_FILE = path.join(ROOT, ".env");
if (fs.existsSync(ENV_FILE)) {
    process.loadEnvFile(ENV_FILE);
}

async function main() {
    // The same database as the server, so stop a server that uses the local one first
    const { db, close } = await openDatabase(databaseLocation(ROOT));
    const rl = createInterface({
        input: process.stdin,
        output: process.stdout
    });
    const username = (await rl.question("Username: ")).trim();
    // Lowercase, like the emails of registered accounts, so sign-in finds it
    const email = (await rl.question("Email: ")).trim().toLowerCase();
    const password = await rl.question("Password: ");
    const confirm = await rl.question("Confirm password: ");
    rl.close();

    try {
        if (!username || !email || !password) {
            console.error("Error: all fields are required");
            process.exitCode = 1;
            return;
        }

        if (password !== confirm) {
            console.error("Error: passwords do not match");
            process.exitCode = 1;
            return;
        }

        const hash = await bcrypt.hash(password, 10);

        try {
            await db
                .insert(users)
                .values({ username, email, password: hash, superuser: true });
        } catch (err) {
            console.error("Error: failed to create superuser");
            console.error(err instanceof Error ? err.message : err);
            process.exitCode = 1;
            return;
        }

        console.log(`Superuser ${username} created`);
    } finally {
        // Lets a local database finish writing, and lets the process end
        await close();
    }
}

main();
