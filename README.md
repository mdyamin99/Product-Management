# Product Management — Product Monitor

> A production-style **product catalogue API + dashboard** built to exercise a
> realistic distributed stack: **PostgreSQL + Prisma**, **Redis** caching,
> **Kafka → RabbitMQ** event streaming, **OpenTelemetry** tracing/metrics, and a
> **React 19 + Tailwind 4** frontend — deployed on **Vercel** with **Neon
> Postgres**.

**Repository:** https://github.com/mdyamin99/Product-Management

---

## Table of contents

- [Live demo](#live-demo)
- [Screenshots](#screenshots)
- [Overview](#overview)
- [Tech stack](#tech-stack)
- [Features](#features)
- [Architecture](#architecture)
- [Dependencies](#dependencies)
- [Running locally](#running-locally)
- [Deployment](#deployment)
- [Why these technologies](#why-these-technologies)
- [Challenges faced & problems solved](#challenges-faced--problems-solved)
- [Project structure](#project-structure)
- [Authentication](#authentication)
- [Environment variables](#environment-variables)
- [Testing](#testing)
- [Relevant links](#relevant-links)

---

## Live demo

| What | URL |
| --- | --- |
| 🖥️ **Dashboard (live)** | https://product-management-nine-psi.vercel.app |
| ⚙️ **API (live)** | https://product-management-api-inky.vercel.app |
| 📦 **Source code** | https://github.com/mdyamin99/Product-Management |

Demo login (seeded account on the live site):

```
demo@product-monitor.app / Passw0rd!123
```

---

## Screenshots

### Dashboard — product list

![Product Monitor dashboard](docs/dashboard.png)

### Activity tab — live event pipeline (Kafka → RabbitMQ → Redis)

![Event activity feed](docs/activity.png)

---

## Overview

**Product Monitor** is a full-stack product catalogue application:

- **Backend** — an Express 5 + Prisma REST API written in TypeScript (ESM),
  with JWT auth, Redis caching, Zod validation, rate limiting, e-mail
  notifications and a dual-broker event pipeline.
- **Frontend** — a React 19 + Vite + Tailwind 4 dashboard for managing products,
  inspecting the cache/data source of a read, and watching the event stream in
  real time.
- **Infrastructure** — a single `compose.yaml` brings up Postgres, Redis,
  Kafka, RabbitMQ, Mailpit, Jaeger, Prometheus, Grafana and an OTel collector.

The interesting part is not the CRUD — it is how the system behaves when pieces
of it fail: every broker has a fallback path, so the app keeps working when
Redis, Kafka or RabbitMQ are down (and it is deployed on Vercel, where none of
them run at all).

---

## Tech stack

| Layer | Technology |
| --- | --- |
| Runtime | Node.js (ESM), TypeScript 6 |
| API framework | Express 5 |
| Database | PostgreSQL 16 + Prisma ORM (Neon in production) |
| Cache / rate limit / feed | Redis 7 (in-process fallback when unavailable) |
| Event streaming | Kafka (KafkaJS) → RabbitMQ (amqplib) |
| Auth | JWT (access + rotating refresh), bcrypt, httpOnly cookies |
| Validation | Zod |
| E-mail | Nodemailer + Mailpit (local) |
| Frontend | React 19, React Router 7, Vite 8, Tailwind CSS 4, lucide-react |
| Observability | OpenTelemetry → Jaeger, Prometheus, Grafana |
| Load testing | k6 |
| Containers | Docker Compose |
| Hosting | Vercel (API serverless function + static dashboard), Neon Postgres |

---

## Features

**Authentication & security**

- Register / login / logout / refresh / `me`, plus forgot- and reset-password
  with a 6-digit e-mailed code.
- 15-minute access token (in memory) + 7-day refresh token delivered **only** as
  an `httpOnly` cookie scoped to `Path=/api/auth`.
- Refresh-token **rotation** with token *families*: reuse after rotation is
  treated as theft and revokes the family — except inside a 30-second grace
  window, so two tabs can refresh concurrently.
- Zod validation with field-level errors, bcrypt cost 12, dummy comparison on
  unknown e-mails (no timing leak), generic error messages.
- Per-IP fixed-window rate limits on login/register/refresh/reset, Redis-backed
  with an in-process fallback.
- Security headers (`nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`,
  COOP), CORS locked to `FRONTEND_URL`.

**Products**

- Full CRUD (`POST/PATCH/DELETE/GET /api/products[/:id]`), BDT-formatted
  prices, optimistic cache invalidation on writes.
- **Cache-aware reads**: the response reports `source: CACHE | DATABASE`, and
  the dashboard renders it with the measured response time.
- In-memory cache fallback when Redis is unreachable.

**Event streaming**

- Every product operation — including **reads** — publishes an event:
  `product.created` / `updated` / `deleted` / `fetched`, plus
  `user.registered` / `user.loggedin`.
- Kafka topic → forwarder with **manual offset commit** → RabbitMQ topic
  exchange → queue → consumer writes the Redis activity feed.
- Dashboard **Activity tab**: per-type counters plus a rolling list of the last
  50 consumed events, polled every 5 seconds.
- Self-healing brokers: RabbitMQ re-registers consumers on reconnect, Kafka
  retries its initial connection, and both have direct-delivery fallbacks so an
  e-mail or an activity entry is never silently dropped.

**Ops**

- OpenTelemetry traces/metrics exported to the OTel collector → Jaeger and
  Prometheus, dashboards in Grafana.
- k6 load-test scenario (90% reads / 10% writes) that streams metrics into
  Prometheus/Grafana.
- Three templated e-mails (welcome, welcome-back, reset code) via Mailpit
  locally or SMTP (Gmail App Password) in production.

---

## Architecture

```
                        ┌──────────────┐
   Browser ───────────► │ React (Vite) │  dashboard at :5173
                        └──────┬───────┘
                               │  /api  (same-origin rewrite in production)
                        ┌──────▼───────┐
                        │ Express 5 API│  auth · products · cache · rate limit
                        └──┬───┬───┬───┘
              ┌────────────┘   │   └────────────┐
        ┌─────▼─────┐   ┌──────▼──────┐   ┌─────▼──────┐
        │ PostgreSQL │   │    Redis    │   │   Kafka    │
        │  (Prisma)  │   │ cache/feed │   │ auth.events│
        └────────────┘   └──────┬──────┘   │ product.events
                               │          └─────┬──────┘
                               │          ┌─────▼──────┐
                               │          │  forwarder │  manual offset commit
                               │          └─────┬──────┘
                               │          ┌─────▼──────┐
                               └──────────┤  RabbitMQ  │  topic exchange
                                        └─────┬──────┘
                                              ▼
                               notifications · activity feed · e-mail
```

Observability sidecar: `OTLP → otel-collector → Jaeger + Prometheus → Grafana`.

---

## Dependencies

### Backend (`backend/package.json`)

| Package | Purpose |
| --- | --- |
| `express` | HTTP server / routing |
| `@prisma/client`, `prisma` | Type-safe PostgreSQL ORM and migrations |
| `redis` | Cache, rate-limit counters, activity feed |
| `kafkajs` | Kafka producer/consumer |
| `amqplib` | RabbitMQ publisher/consumer |
| `jsonwebtoken`, `bcryptjs` | JWT signing/verification, password hashing |
| `cookie-parser`, `cors` | Refresh-cookie parsing, CORS policy |
| `zod` | Request validation + env validation |
| `nodemailer` | Transactional e-mail |
| `dotenv` | Local `.env` loading |
| `@opentelemetry/*`, `@prisma/instrumentation` | Traces and metrics |
| `tsx`, `typescript` | Dev runner and type checking |

### Frontend (`frontend/package.json`)

| Package | Purpose |
| --- | --- |
| `react`, `react-dom` | UI runtime |
| `react-router-dom` | Routes (`/login`, `/register`, `/forgot-password`, `/reset-password`, `/`) |
| `vite`, `@vitejs/plugin-react` | Build tooling and HMR |
| `tailwindcss`, `@tailwindcss/vite` | Utility-first styling |
| `lucide-react` | Icons |
| `eslint`, `typescript-eslint` | Linting |

### Infrastructure (`compose.yaml`)

`postgres` · `redis` · `kafka` (+ `kafka-ui`) · `rabbitmq` · `mailpit` ·
`backend` · `frontend` · `jaeger` · `otel-collector` · `prometheus` ·
`grafana` · `loadtest` (k6)

---

## Running locally

### Prerequisites

- **Node.js 20+** (24/26 recommended) and npm
- **Docker + Docker Compose**
- *(optional)* `k6` for load tests

### 1. Start the infrastructure

```bash
docker compose up -d postgres redis kafka rabbitmq mailpit
```

Add `jaeger otel-collector prometheus grafana` when you want traces and
dashboards.

### 2. Configure the backend

```bash
cd backend
cp .env.example .env
# set JWT_ACCESS_SECRET and JWT_REFRESH_SECRET (32+ chars, different values)
npx prisma migrate deploy     # apply migrations
```

Leave `SMTP_HOST` empty to print e-mails to the console, or use
`SMTP_HOST=localhost` to land them in Mailpit (http://localhost:8025).

### 3. Run the API → http://localhost:3000

```bash
cd backend
npm run dev
```

### 4. Run the dashboard → http://localhost:5173

```bash
cd frontend
npm run dev
```

### 5. Or bring up everything at once

```bash
docker compose up --build
```

### Local service URLs

| Service | URL |
| --- | --- |
| API | http://localhost:3000 |
| Dashboard | http://localhost:5173 |
| Mailpit UI | http://localhost:8025 |
| Kafka UI | http://localhost:8080 |
| RabbitMQ | http://localhost:15672 |
| Jaeger | http://localhost:16686 |
| Prometheus | http://localhost:9090 |
| Grafana | http://localhost:3001 |

---

## Deployment

The project is deployed as **two Vercel projects** from one repository:

| Project | Root directory | Live URL |
| --- | --- | --- |
| `product-management-api` | `backend/` | https://product-management-api-inky.vercel.app |
| `product-management` | `frontend/` | https://product-management-nine-psi.vercel.app |

Key points:

- `backend/api/index.js` is the serverless entrypoint. It imports **only the
  HTTP app** — the Kafka/RabbitMQ/Redis consumers started by `src/server.ts`
  are long-lived processes and cannot run inside a function. The app degrades
  gracefully without them.
- `backend/vercel.json` rewrites `/(.*) → /api`; `frontend/vercel.json`
  rewrites `/api/:path* →` the API deployment and everything else →
  `index.html` (SPA fallback), so the browser talks to a **single origin** and
  cookies stay same-site.
- Database is **Neon** (pooled `DATABASE_URL`); Redis/Kafka/RabbitMQ are not
  available on Vercel, so the in-memory cache and direct activity persistence
  paths are used there.
- `VITE_API_URL=/api` is baked in at build time — **set it through the Vercel
  CLI with stdin** (`printf '/api' | vercel env update VITE_API_URL
  --environment production -y`), because Git Bash rewrites a bare `/api`
  argument into `C:/Program Files/Git/api`.

```bash
# from the repository root
vercel --prod -p product-management -y      # frontend
cd backend && vercel --prod -p product-management-api -y
```

---

## Why these technologies

- **PostgreSQL + Prisma** — products, users and refresh-token families are
  relational data with real integrity requirements; Prisma gives generated
  types, migrations and safe query building without hand-written SQL.
- **Redis** — one store solves three problems at once: response caching with
  TTL, atomic rate-limit counters, and a capped list for the activity feed.
  Because it is also the least critical of the three stateful services, it has
  an in-process fallback.
- **Kafka** — a durable, ordered, replayable log. Producers never wait for
  consumers, and offsets are committed by us, so a crash cannot lose an event.
- **RabbitMQ** — topic exchanges give routing/fan-out (`product.#`,
  `user.#`) and a friendly management UI for queues, redelivery and retries.
  Using **both** mirrors the common real-world pattern: Kafka as the system of
  record, RabbitMQ as the delivery layer.
- **OpenTelemetry + Jaeger/Prometheus/Grafana** — vendor-neutral instrumentation
  so a request can be traced end-to-end and SLOs can be graphed.
- **React 19 + Vite + Tailwind 4** — fast builds, hooks-first data fetching and
  a consistent utility-class UI without maintaining a component library.
- **Zod** — one schema validates the request body *and* the environment, and
  `z.infer` gives the matching TypeScript types for free.
- **k6** — load tests written in JavaScript that publish metrics straight into
  the same Prometheus/Grafana stack used by the app.
- **Docker Compose** — the whole distributed stack runs with one command on any
  machine, with no local Postgres/Kafka/RabbitMQ installs.

---

## Challenges faced & problems solved

1. **Events must never be lost between two brokers.**
   Kafka → RabbitMQ is a fan-out across process boundaries, so a naive
   auto-commit can drop messages on a crash. Solved with a forwarder that
   **commits offsets only after the forward attempt**, plus a direct-delivery
   path when RabbitMQ is down — a welcome e-mail is never silently dropped.

2. **Consumers and brokers that come and go.**
   RabbitMQ re-registers every consumer on each reconnect, and Kafka retries
   its initial connection in the background (`onKafkaReady`), so the stack
   recovers on its own instead of needing a restart.

3. **Running long-lived consumers on serverless.**
   Vercel functions are ephemeral: no background loops survive. Solved by
   splitting the entrypoint — `server.ts` starts consumers for local/Docker
   runs, while `api/index.js` mounts only the HTTP app — and by giving the app
   a tested degraded mode (in-memory cache, direct activity persistence,
   console/SMTP e-mail).

4. **Two browser tabs logging each other out.**
   Refresh tokens rotate on every use, so concurrent refreshes from two tabs
   looked like token theft. Solved with token *families* plus a **30-second
   grace window**: genuinely reused (stolen) tokens revoke the whole family,
   while legitimate parallel refreshes do not.

5. **Login timing leaking which accounts exist.**
   Solved by running a dummy bcrypt comparison when the e-mail is unknown, so
   response time is identical for existing and non-existing users.

6. **Cache correctness on writes.**
   Reads are cached at two levels (list + item). Writes invalidate both keys,
   and the k6 scenario exercises the exact invalidation mix (90% reads / 10%
   writes) to catch stale reads.

7. **Cross-site cookies vs. XSS.**
   Rather than a cross-origin API with `SameSite=None`, production proxies
   `/api` through the frontend's own domain and scopes the refresh cookie to
   `Path=/api/auth` — JavaScript can never read it and it is never attached to
   ordinary API calls.

8. **Deploy-time environment corruption (Git Bash path mangling).**
   Setting `VITE_API_URL=/api` from Git Bash silently produced
   `C:/Program Files/Git/api`, which was baked into the bundle and broke every
   API call on the live site. Diagnosed by fetching the deployed JS bundle and
   grepping for the constant; fixed by piping the value through stdin.

9. **React lint rules vs. async state updates.**
   `react-hooks/set-state-in-effect` rejects helpers that write state after an
   `await`, so effects update state only from promise callbacks (with a
   cancellation flag for the polling activity feed).

10. **Observability across services.**
    Traces and metrics from Express and Prisma are exported through a single
    OTel collector, so one request can be followed from dashboard → API →
    Postgres → Kafka → RabbitMQ and graphed in Grafana.

---

## Project structure

```
Product-Management/
├── backend/               Express 5 + Prisma API (TypeScript, ESM)
│   ├── api/index.js       Vercel serverless entrypoint
│   ├── prisma/            schema + migrations
│   ├── src/
│   │   ├── config/        env (Zod), prisma, redis, kafka, rabbitmq, jwt, mailer
│   │   ├── modules/       auth · products · events
│   │   ├── middleware/    auth · error · rate limit
│   │   ├── app.ts         HTTP app (no background consumers)
│   │   ├── server.ts      local/Docker entry (starts consumers)
│   │   └── bootstrap.ts   dev entry
│   └── vercel.json
├── frontend/              React 19 + Vite + Tailwind 4
│   └── src/
│       ├── api/client.ts  fetch wrapper, refresh-token rotation
│       ├── auth/          AuthProvider / AuthContext
│       ├── pages/         Login · Register · ForgotPassword · ResetPassword
│       └── App.tsx        dashboard (products, add/edit, fetch & cache, activity)
├── compose.yaml           Postgres, Redis, Kafka, RabbitMQ, Mailpit, OTel, Grafana
├── observability/         OTel collector + Prometheus/Grafana provisioning
├── loadtest/k6/           k6 scenario for the products API
└── docs/                  README screenshots
```

---

## Authentication

### Routes

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/auth/register` | Creates the account and signs you in |
| POST | `/api/auth/login` | Publishes a `user.loggedin` event |
| POST | `/api/auth/refresh` | Rotates the refresh cookie, new access token |
| POST | `/api/auth/logout` | Revokes the session, clears the cookie |
| GET | `/api/auth/me` | Requires `Authorization: Bearer <token>` |
| POST | `/api/auth/forgot-password` | Always 200, e-mails a 6-digit code, never reveals whether the address exists |
| POST | `/api/auth/reset-password` | Consumes the code, revokes all sessions |

### Token model

- **Access token** — 15-minute JWT returned in the response body and held in
  memory on the client. Sent as `Authorization: Bearer …`.
- **Refresh token** — 7-day JWT delivered **only** as an `httpOnly`,
  `SameSite=Lax` cookie scoped to `Path=/api/auth`, so JavaScript (and
  therefore XSS) cannot read it and it is never attached to ordinary API
  calls.

Refresh tokens are **rotated on every use** and stored in Postgres as a
SHA-256 hash. Each sign-in creates a *family* (one per device session):

- Presenting a rotated token again is treated as theft and revokes the whole
  family — unless it arrives within a **30-second grace window**, which is
  what lets two browser tabs refresh concurrently without logging each other
  out.
- Changing a password revokes every outstanding session.

### Messaging flow

A sign-in publishes an event that fans out before any e-mail is written:

```
POST /api/auth/login
   └─> Kafka  topic "auth.events"
          └─> forwarder (manual offset commit)
                 └─> RabbitMQ  exchange "auth.events"  binding "user.#"
                        └─> queue "auth.notifications"
                               └─> Nodemailer  ->  welcome-back e-mail
```

`user.registered` follows the same path on signup. If Kafka is unavailable
the notification is delivered directly instead, and if RabbitMQ is down the
Kafka forwarder delivers it.

Product events use a parallel topology (`product.events` topic/exchange,
`product.notifications` queue):

```
POST /api/products[/:id]   (create / update / delete / fetch)
   └─> Kafka  topic "product.events"
          └─> forwarder (manual offset commit)
                 └─> RabbitMQ  exchange "product.events"  binding "product.#"
                        └─> queue "product.notifications"
                               └─> Redis activity feed
                                      └─> GET /api/products/activity
                                             └─> dashboard "Activity" tab
```

### E-mail

[Nodemailer](https://nodemailer.com) sends three templated messages: welcome,
welcome-back, and a **6-digit password-reset code** (stored only as a peppered
HMAC, caps at 5 wrong attempts, expires after 30 minutes).

- `SMTP_HOST` **unset**: messages are printed to the console (works on a fresh
  clone with no mail server).
- `SMTP_HOST=localhost` / `mailpit`: messages land at http://localhost:8025.
- **Gmail:** `SMTP_HOST=smtp.gmail.com` + `SMTP_USER` + `SMTP_PASS` (an
  [App Password](https://myaccount.google.com/apppasswords)).

---

## Environment variables

All settings are validated by Zod at startup (`backend/src/config/env.ts`);
a missing or malformed value prints exactly which key is wrong and exits.
See `backend/.env.example` for the full annotated list.

The frontend has a single setting, `VITE_API_URL` (see
`frontend/.env.example`), inlined into the bundle at build time — use `/api` in
production so calls go through the same-origin rewrite.

The two secrets that matter most:

```bash
JWT_ACCESS_SECRET=...    # 32+ characters
JWT_REFRESH_SECRET=...   # 32+ characters, and different from the above
```

---

## Testing

```bash
cd backend  && npm run typecheck   # tsc --noEmit
cd frontend && npm run build        # tsc -b && vite build
cd frontend && npm run lint         # eslint
```

Load test against a running local backend:

```bash
k6 run loadtest/k6/products.js
```

---

## Relevant links

- **Live dashboard** — https://product-management-nine-psi.vercel.app
- **Live API** — https://product-management-api-inky.vercel.app
- **Repository** — https://github.com/mdyamin99/Product-Management
- **Local UIs** — Mailpit :8025 · Kafka UI :8080 · RabbitMQ :15672 ·
  Jaeger :16686 · Grafana :3001 · Prometheus :9090

---

## Contributing

Issues and pull requests are welcome — fork the repo, open a PR, and describe
what you changed and why.
