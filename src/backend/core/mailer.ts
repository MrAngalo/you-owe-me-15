import nunjucks from "nunjucks";
import path from "path";

const TEMPLATES_DIR = path.join(__dirname, "../templates");

export const htmlTemplates = new nunjucks.Environment(
    new nunjucks.FileSystemLoader(TEMPLATES_DIR),
    { autoescape: true }
);

// Plain text is not HTML, so escaping would show "&lt;" instead of "<"
export const textTemplates = new nunjucks.Environment(
    new nunjucks.FileSystemLoader(TEMPLATES_DIR),
    { autoescape: false }
);

export interface MailMessage {
    to: string;
    subject: string;
    html: string;
    text: string;
}

export interface Mailer {
    // Rejects when Mailgun cannot be reached or does not accept the message
    send(message: MailMessage): Promise<void>;
    // False when the Mailgun settings are missing, so the routes that send email can say so
    enabled: boolean;
}

// Sends over Mailgun's HTTPS API, so no SMTP port has to be open
export function createMailer(): Mailer {
    const apiKey = process.env.MAILGUN_API_KEY;
    const domain = process.env.MAILGUN_DOMAIN;
    const from = process.env.MAIL_FROM;
    // The EU region uses a different host
    const apiUrl = process.env.MAILGUN_API_URL || "https://api.mailgun.net";

    return {
        enabled: Boolean(apiKey && domain && from),
        async send({ to, subject, html, text }) {
            const response = await fetch(`${apiUrl}/v3/${domain}/messages`, {
                method: "POST",
                headers: {
                    Authorization: `Basic ${Buffer.from(`api:${apiKey}`).toString("base64")}`
                },
                body: new URLSearchParams({
                    from: from!,
                    to,
                    subject,
                    html,
                    text
                }),
                // Default is no limit, too long to wait for an unreachable server
                signal: AbortSignal.timeout(10_000)
            });
            if (!response.ok) {
                throw new Error(
                    `Mailgun answered ${response.status}: ${await response.text()}`
                );
            }
        }
    };
}
