import bcrypt from "bcryptjs";
import { and, desc, eq, gt, ne, notInArray, sql } from "drizzle-orm";
import { Router } from "express";
import { removeNulFromBody } from "../core/text";
import { createToken, hashToken } from "../core/token";
import { Database, uniqueViolation } from "../core/database";
import { passwordResets, sessions, users } from "./models";
import { Mailer } from "../core/mailer";
import { sendResetPasswordEmail } from "./emails";
import {
    cookieOptions,
    createRequireSession,
    readCookie,
    SESSION_COOKIE
} from "./middleware";
import {
    forgotPasswordBody,
    registerBody,
    RESET_ERROR,
    resetPasswordBody,
    resetPasswordVerifyBody,
    signInBody
} from "./schemas";

/*
 * This is used when an account does not exist, so password validation
 * takes as long to compute for existing and non-existing users
 */
const DUMMY_HASH = bcrypt.hashSync("dummy-password", 10);

// The unique index of usernames, which ignores case
const USERNAME_INDEX = "users_username_lower_idx";

export function createAuthRouter(db: Database, mailer: Mailer): Router {
    const router = Router();
    router.use(removeNulFromBody);
    const requireSession = createRequireSession(db);

    // Does nothing when the token has no session
    async function deleteSession(token: string): Promise<void> {
        await db
            .delete(sessions)
            .where(eq(sessions.tokenHash, hashToken(token)));
    }

    // Undefined when the reset link does not exist or has expired
    async function findValidReset(
        tokenHash: string
    ): Promise<{ userId: string } | undefined> {
        const [reset] = await db
            .select({ userId: passwordResets.userId })
            .from(passwordResets)
            .where(
                and(
                    eq(passwordResets.tokenHash, tokenHash),
                    gt(passwordResets.expiresAt, new Date())
                )
            );
        return reset;
    }

    router.post("/sign-in", async (req, res) => {
        const body = signInBody.safeParse(req.body ?? {});
        if (!body.success) {
            res.status(400).json({ error: body.error.issues[0].message });
            return;
        }
        const { email, password } = body.data;

        const [user] = await db
            .select({ id: users.id, password: users.password })
            .from(users)
            .where(eq(users.email, email));

        const matches = await bcrypt.compare(
            password,
            user?.password ?? DUMMY_HASH
        );

        // Same answer for an unknown email and a wrong password
        if (!user || !matches) {
            res.status(401).json({ error: "Incorrect email or password" });
            return;
        }

        // The new cookie replaces this browser's previous session, so that token is not needed anymore
        const previous = readCookie(req.headers.cookie, SESSION_COOKIE);
        if (previous) {
            await deleteSession(previous);
        }

        const token = createToken();
        // Sessions last 7 days
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

        await db.insert(sessions).values({
            tokenHash: hashToken(token),
            userId: user.id,
            expiresAt
        });

        res.cookie(SESSION_COOKIE, token, {
            ...cookieOptions(),
            expires: expiresAt
        });
        res.status(204).end();
    });

    /*
     * Creates an account without signing in. A taken username gets a 409, but a taken
     * email gets the same 204 as a new account, so the answer does not reveal which
     * emails are registered
     */
    router.post("/register", async (req, res) => {
        const body = registerBody.safeParse(req.body ?? {});
        if (!body.success) {
            res.status(400).json({ error: body.error.issues[0].message });
            return;
        }
        const { username, email, password } = body.data;

        // Hashed before any lookup, so a taken email takes as long to answer as a new one
        const hash = await bcrypt.hash(password, 10);

        const [usernameTaken] = await db
            .select({ id: users.id })
            .from(users)
            .where(eq(sql`lower(${users.username})`, username.toLowerCase()));
        if (usernameTaken) {
            res.status(409).json({ error: "Username is taken" });
            return;
        }

        try {
            await db.insert(users).values({ username, email, password: hash });
        } catch (error) {
            const index = uniqueViolation(error);
            // Another request took the username after the check, the unique index catches it
            if (index === USERNAME_INDEX) {
                res.status(409).json({ error: "Username is taken" });
                return;
            }
            // A taken email gets the same answer as a new account
            if (index === undefined) {
                throw error;
            }
        }

        res.status(204).end();
    });

    /*
     * Emails reset instructions when an account uses the address. The answer is the
     * same either way, and the email is sent in the background so the response time
     * does not reveal whether the account exists
     */
    router.post("/forgot-password", async (req, res) => {
        const body = forgotPasswordBody.safeParse(req.body ?? {});
        if (!body.success) {
            res.status(400).json({ error: body.error.issues[0].message });
            return;
        }
        const { email } = body.data;

        // Checked before the lookup, so this answer does not reveal whether the account exists
        if (!mailer.enabled) {
            res.status(503).json({ error: "Email is unavailable" });
            return;
        }

        const [user] = await db
            .select({
                id: users.id,
                username: users.username,
                email: users.email
            })
            .from(users)
            .where(eq(users.email, email));

        if (user) {
            const token = createToken();

            await db.insert(passwordResets).values({
                tokenHash: hashToken(token),
                userId: user.id,
                // Reset links last 30 minutes
                expiresAt: new Date(Date.now() + 30 * 60 * 1000)
            });

            /*
             * Keeps the new link and the 2 newest other valid links, and deletes the rest,
             * including expired ones. The new link is excluded from the ordering because links
             * made in the same second have the same creation time, and it must never be deleted
             */
            const kept = db
                .select({ tokenHash: passwordResets.tokenHash })
                .from(passwordResets)
                .where(
                    and(
                        eq(passwordResets.userId, user.id),
                        ne(passwordResets.tokenHash, hashToken(token)),
                        gt(passwordResets.expiresAt, new Date())
                    )
                )
                .orderBy(desc(passwordResets.createdAt))
                .limit(2);
            await db
                .delete(passwordResets)
                .where(
                    and(
                        eq(passwordResets.userId, user.id),
                        ne(passwordResets.tokenHash, hashToken(token)),
                        notInArray(passwordResets.tokenHash, kept)
                    )
                );

            sendResetPasswordEmail(mailer, user, token).catch((error: Error) =>
                console.warn(
                    `[mail] WARNING: Could not send reset password email: ${error.message}`
                )
            );
        }

        res.status(204).end();
    });

    // Lets the reset password page check its link before showing the form
    router.post("/reset-password/verify", async (req, res) => {
        const body = resetPasswordVerifyBody.safeParse(req.body ?? {});
        if (
            !body.success ||
            !(await findValidReset(hashToken(body.data.token)))
        ) {
            res.status(400).json({ error: RESET_ERROR });
            return;
        }
        res.status(204).end();
    });

    /*
     * Sets a new password from a reset link. Every reset link of the user stops working,
     * and every session is signed out, so anyone else using the account loses access
     */
    router.post("/reset-password", async (req, res) => {
        const tokenBody = resetPasswordVerifyBody.safeParse(req.body ?? {});
        const tokenHash = tokenBody.success
            ? hashToken(tokenBody.data.token)
            : "";

        /*
         * Checked first, so a dead link is reported before any password rule,
         * and a made-up link does not cost a bcrypt hash
         */
        if (!(await findValidReset(tokenHash))) {
            res.status(400).json({ error: RESET_ERROR });
            return;
        }
        const body = resetPasswordBody.safeParse(req.body ?? {});
        if (!body.success) {
            res.status(400).json({ error: body.error.issues[0].message });
            return;
        }

        const hash = await bcrypt.hash(body.data.password, 10);

        /*
         * The link is deleted to claim it, and only one of two requests that use it at the same
         * time deletes it, so it cannot be used twice. The other one is told the link is dead
         */
        const changed = await db.transaction(async (tx) => {
            const [reset] = await tx
                .delete(passwordResets)
                .where(
                    and(
                        eq(passwordResets.tokenHash, tokenHash),
                        gt(passwordResets.expiresAt, new Date())
                    )
                )
                .returning({ userId: passwordResets.userId });
            if (!reset) {
                return false;
            }
            await tx
                .update(users)
                .set({ password: hash })
                .where(eq(users.id, reset.userId));
            await tx
                .delete(passwordResets)
                .where(eq(passwordResets.userId, reset.userId));
            await tx.delete(sessions).where(eq(sessions.userId, reset.userId));
            return true;
        });
        if (!changed) {
            res.status(400).json({ error: RESET_ERROR });
            return;
        }

        res.status(204).end();
    });

    // Returns the signed-in user, or 401 when the session is missing or expired
    router.get("/me", requireSession, async (req, res) => {
        const [user] = await db
            .select({ username: users.username })
            .from(users)
            .where(eq(users.id, req.userId!));
        res.json(user);
    });

    // Signing out twice or without a session does not produce an error
    router.post("/sign-out", async (req, res) => {
        const token = readCookie(req.headers.cookie, SESSION_COOKIE);
        if (token) {
            await deleteSession(token);
        }

        res.clearCookie(SESSION_COOKIE, cookieOptions());
        res.status(204).end();
    });

    return router;
}
