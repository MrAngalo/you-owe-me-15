import { RequestHandler } from "express";

/*
 * Removes every NUL character from the strings of a parsed JSON value. Postgres cannot store one
 * in text, and fails a query that has one with a 500, so it is dropped before anything reads it
 */
export function removeNul<T>(value: T): T {
    if (typeof value === "string") {
        return value.replaceAll("\0", "") as T;
    }
    if (Array.isArray(value)) {
        return value.map(removeNul) as T;
    }
    if (value !== null && typeof value === "object") {
        return Object.fromEntries(
            Object.entries(value).map(([key, entry]) => [key, removeNul(entry)])
        ) as T;
    }
    return value;
}

// Cleans the JSON body of a request, which a router uses before any of its routes read it
export const removeNulFromBody: RequestHandler = (req, _res, next) => {
    req.body = removeNul(req.body);
    next();
};
