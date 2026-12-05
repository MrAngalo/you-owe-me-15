/// <reference types="node" />
import { defineConfig } from "drizzle-kit";

export default defineConfig({
    dialect: "sqlite",
    schema: "./src/backend/core/models.ts",
    out: "./drizzle",
    dbCredentials: {
        // Relative to the project root, where drizzle-kit runs. The server opens the same file
        url: "data/app.db"
    }
});
