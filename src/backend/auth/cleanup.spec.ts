import { scheduleCleanup } from "./cleanup";
import { AppDatabase, openDatabase } from "../core/database";
import { passwordResets, sessions, users } from "./models";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let database: AppDatabase;
let userId: string;

beforeEach(async () => {
    // Only the clock and the interval are faked, the database needs the other timers
    vi.useFakeTimers({
        now: new Date("2026-11-10T12:00:00Z"),
        toFake: ["Date", "setInterval", "clearInterval"]
    });
    database = await openDatabase(":memory:");
    [{ id: userId }] = await database.db
        .insert(users)
        .values({ username: "alice", email: "alice@test.dev", password: "x" })
        .returning({ id: users.id });
});

afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    await database.close();
});

// Adds a session and a reset link that both expire this many minutes from now
async function addRows(minutes: number): Promise<void> {
    const expiresAt = new Date(Date.now() + minutes * MINUTE);
    await database.db
        .insert(sessions)
        .values({ tokenHash: `session ${minutes}`, userId, expiresAt });
    await database.db
        .insert(passwordResets)
        .values({ tokenHash: `reset ${minutes}`, userId, expiresAt });
}

async function remaining(): Promise<string[]> {
    const rows = [
        ...(await database.db
            .select({ tokenHash: sessions.tokenHash })
            .from(sessions)),
        ...(await database.db
            .select({ tokenHash: passwordResets.tokenHash })
            .from(passwordResets))
    ];
    return rows.map((row) => row.tokenHash).sort();
}

describe("scheduleCleanup", () => {
    it("deletes only expired sessions and reset links", async () => {
        await addRows(-1);
        await addRows(30);

        await scheduleCleanup(database.db);

        expect(await remaining()).toEqual(["reset 30", "session 30"]);
    });

    it("deletes rows that expired since the last run every hour", async () => {
        await addRows(30);
        await addRows(90);
        await scheduleCleanup(database.db);

        await vi.advanceTimersByTimeAsync(HOUR);

        await vi.waitFor(async () =>
            expect(await remaining()).toEqual(["reset 90", "session 90"])
        );
    });

    it("warns instead of throwing when the database fails", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        await database.close();

        await expect(scheduleCleanup(database.db)).resolves.toBeUndefined();
        await vi.advanceTimersByTimeAsync(HOUR);

        await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("[clean]"));
    });
});
