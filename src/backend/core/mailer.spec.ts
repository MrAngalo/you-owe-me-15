import { createMailer } from "./mailer";

const message = {
    to: "alice@test.dev",
    subject: "Hello",
    html: "<p>Hi</p>",
    text: "Hi"
};

beforeEach(() => {
    vi.stubEnv("MAILGUN_API_KEY", "key-123");
    vi.stubEnv("MAILGUN_DOMAIN", "mg.test.dev");
    vi.stubEnv("MAILGUN_API_URL", "");
    vi.stubEnv("MAIL_FROM", "You Owe Me 15 <no-reply@mg.test.dev>");
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

describe("createMailer", () => {
    it("is disabled when a Mailgun setting is missing", () => {
        vi.stubEnv("MAILGUN_API_KEY", "");

        expect(createMailer().enabled).toBe(false);
    });

    it("is enabled when the Mailgun settings are set", () => {
        expect(createMailer().enabled).toBe(true);
    });

    it("posts the message to the domain's messages endpoint with the api key", async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
        vi.stubGlobal("fetch", fetchMock);

        await createMailer().send(message);

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe("https://api.mailgun.net/v3/mg.test.dev/messages");
        expect(init.method).toBe("POST");
        expect(init.headers.Authorization).toBe(
            `Basic ${Buffer.from("api:key-123").toString("base64")}`
        );
        expect(Object.fromEntries(init.body)).toEqual({
            from: "You Owe Me 15 <no-reply@mg.test.dev>",
            ...message
        });
    });

    it("uses the api url from the settings, for the EU region", async () => {
        vi.stubEnv("MAILGUN_API_URL", "https://api.eu.mailgun.net");
        const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
        vi.stubGlobal("fetch", fetchMock);

        await createMailer().send(message);

        expect(fetchMock.mock.calls[0][0]).toBe(
            "https://api.eu.mailgun.net/v3/mg.test.dev/messages"
        );
    });

    it("rejects when Mailgun does not accept the message", async () => {
        vi.stubGlobal(
            "fetch",
            vi
                .fn()
                .mockResolvedValue(new Response("Forbidden", { status: 401 }))
        );

        await expect(createMailer().send(message)).rejects.toThrow(
            "Mailgun answered 401: Forbidden"
        );
    });
});
