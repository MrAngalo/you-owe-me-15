/// <reference types="node" />
import { defineConfig } from "drizzle-kit";

const url = process.env.DATABASE_URL;

export default defineConfig({
    dialect: "postgresql",
    schema: "./src/backend/core/models.ts",
    out: "./drizzle",
    // Without DATABASE_URL, db:migrate and db:studio use the local database the server opens
    ...(url
        ? { dbCredentials: { url } }
        : { driver: "pglite", dbCredentials: { url: "data/pgdata" } })
});
