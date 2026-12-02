# you-owe-me-15

## Node.js

Developed with Node.js v24.15.0.

## Install

```sh
npm install
cd src/frontend && npm install
```

Create a local `.env` from the template and edit the values.

```sh
cp .env.example .env
```

## Email

Emails are sent through the [Mailgun](https://www.mailgun.com) HTTPS API, so no SMTP port is needed. Add and verify a sending domain in Mailgun, then set these in `.env`:

- `MAILGUN_API_KEY`: the private API key of the domain, from the Mailgun dashboard
- `MAILGUN_DOMAIN`: the verified sending domain
- `MAILGUN_API_URL`: `https://api.mailgun.net`, or `https://api.eu.mailgun.net` for the EU region
- `MAIL_FROM`: the sender shown in the From header, its address must be on `MAILGUN_DOMAIN`

A Mailgun sandbox domain only sends to recipients authorized in the dashboard. If any of the first two or `MAIL_FROM` is missing, the server still starts but logs a warning and does not send email.

Email clients load images from a public URL, so `MAIL_ASSETS_URL` cannot be localhost. Upload the contents of `src/backend/templates/assets/` to a public server, keeping the `img/` folder, and set `MAIL_ASSETS_URL` to the uploaded folder's URL.

## Development

Run both commands in separate terminals

```sh
npm run dev:backend
npm run dev:frontend
```

## Production

```sh
npm run build
npm start
```

## Database

After editing any `src/backend/*/models.ts`:

```sh
npm run db:generate
```

Apply migrations manually:

```sh
npm run db:migrate
```

Browse the database in the browser:

```sh
npm run db:studio
```
