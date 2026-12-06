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

## Receipt scanning

The new receipt form can fill itself in from a photo. The server sends the photo to a vision model running in [Ollama](https://ollama.com), so Ollama has to run on the same machine, or on one the server can reach. Pull the model once:

```sh
ollama pull qwen3-vl:2b-instruct
```

The model needs about 2 GB of GPU memory, or runs on the CPU, slowly. A scan takes a few seconds on a GPU. Both settings are optional in `.env`, and these are the defaults:

- `OLLAMA_URL`: `http://localhost:11434`
- `OLLAMA_MODEL`: `qwen3-vl:2b-instruct`

If Ollama is not running, the form says scanning is unavailable, and the receipt can still be entered by hand.

## Receipt photos

A new receipt needs a photo. It is saved when the receipt is saved, it cannot be changed afterwards, and only the receipt's owner can view it. The server keeps the photos in `data/media`, relative to the project root. The folder is created when the first photo is saved, and it is covered by the `data/` entry in `.gitignore`.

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

The app uses PostgreSQL, through [Drizzle ORM](https://orm.drizzle.team). The server applies pending migrations from `drizzle/` every time it starts.

Set `DATABASE_URL` in `.env` to connect to a Postgres server, for example `postgres://user:password@localhost:5432/app`.

When `DATABASE_URL` is empty, the server runs a local Postgres in `data/pgdata` through [PGlite](https://pglite.dev), so nothing has to be installed. It is meant for development, and only one process can open it at a time: stop the server before running `npm run script:createsuperuser`. Tests use an in-memory PGlite database.

After editing any `src/backend/*/models.ts`:

```sh
npm run db:generate
```

Apply migrations manually, to the database `DATABASE_URL` points to, or to the local one when it is empty:

```sh
npm run db:migrate
```

Browse the database in the browser:

```sh
npm run db:studio
```
