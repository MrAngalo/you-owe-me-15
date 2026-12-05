import { ErrorRequestHandler, RequestHandler } from "express";

/*
 * Answers an API path no router handled. Without this, a GET falls through to the Angular
 * fallback and is answered with index.html, and any other method with an HTML 404 page
 */
export const apiNotFound: RequestHandler = (_req, res) => {
    res.status(404).json({ error: "Not found" });
};

/*
 * Answers errors from the API as JSON. Without this, Express answers them with an HTML page,
 * such as a body over the size limit or JSON that cannot be parsed
 *
 * Only errors that are safe to show are answered here. They come from the body parsers and
 * carry their own status. Anything else is left to Express, which answers 500
 */
export const apiErrorHandler: ErrorRequestHandler = (
    error,
    _req,
    res,
    next
) => {
    if (res.headersSent || !error?.expose) {
        next(error);
        return;
    }

    res.status(error.status).json({ error: error.message });
};
