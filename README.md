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

## Running the app

There are three ways to run it. The first needs Node.js and Ollama installed, the other two only need Docker.

### 1. Development on this machine

Run both commands in separate terminals, or run the `dev` task in VS Code. Leave `DATABASE_URL` empty to use the local database in `data/pgdata`, and start Ollama yourself.

```sh
npm run dev:backend
npm run dev:frontend
```

### 2. Development in Docker

The backend and the frontend rebuild when the source changes, next to Postgres and Ollama. The first start installs the dependencies and downloads the model, which takes a few minutes.

```sh
docker compose -f docker-compose.dev.yaml up
```

The app is on http://localhost:3000, and Postgres on `localhost:5432` with user, password and database `app`. Files are polled because Docker Desktop does not pass change events from the host. After changing a `package-lock.json`, restart the stack and the dependencies install again. Stop it with `docker compose -f docker-compose.dev.yaml down`, add `-v` to delete the database too.

Create a superuser with `docker compose -f docker-compose.dev.yaml exec backend npm run script:createsuperuser`.

### 3. Production

The backend and the built frontend run as one service, next to Postgres and Ollama. Set `POSTGRES_PASSWORD`, `APP_URL` and the Mailgun settings in `.env`, then:

```sh
docker compose -f docker-compose.prod.yaml up -d --build
```

Only the app's port is published, and the app needs HTTPS in front of it, as the session cookie is `secure` in production. The database, the photos and the model live in the volumes `postgres_data`, `media` and `ollama_models`. Create a superuser with `docker compose -f docker-compose.prod.yaml exec app node dist/backend/commands/createsuperuser.js`.

Without Docker, `npm run build` and `npm start` run the same server, with `NODE_ENV=production` and a `DATABASE_URL`.

### Ollama on a GPU

Both compose files run Ollama on an NVIDIA GPU. That needs the NVIDIA Container Toolkit, or Docker Desktop with WSL 2 and a current NVIDIA driver. On a machine without a GPU, remove the `deploy` block of the `ollama` service in the compose file, and Ollama runs on the CPU, slowly.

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
