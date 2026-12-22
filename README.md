# Krikbuzz Live

Real-time cricket match centre: live score, ball-by-ball feed, over predictions, leaderboard, moderated chat and "Ask the match". Teams, players and the match are **simulated**.

Stack: Node 22, Express, `ws`, Postgres, optional Redis, plain HTML/CSS/JS (no build step).

## Run locally

```bash
npm install
npm start          # http://localhost:3000  (embedded Postgres, no setup)
npm test           # unit + contract tests
npm run load -- http://localhost:3000 50 20
```

For AI commentary, routing and moderation: `cp .env.example .env`, add a Groq or Gemini key, then `node --env-file=.env src/server.js`. Without a key the app still works, using template commentary, rule-based Q&A and a word-list filter.

## Deploy (Render)

1. Push this folder to a **public** GitHub repo.
2. Render → New → Blueprint → pick the repo (`render.yaml` creates the web service and Postgres).
3. Enter `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `GROQ_API_KEY` (and/or `GEMINI_API_KEY`).
4. Free instances sleep when idle. Point an uptime monitor at `/api/health` every 5 minutes so the match stays live.

## Architecture

```
browser ──REST──▶ Express API ──▶ Postgres
   ▲                  ▲
   └──WebSocket /ws── hub ◀── bus (memory | Redis) ◀── simulator (one leader)
                                                        └─▶ AI commentary / summary (async)
```

## API

| Route | Auth | Notes |
|---|---|---|
| `GET /api/health` | | `{status:"ok"}` |
| `POST /api/auth/signup`, `/login` | | `{token,user}` |
| `GET /api/matches`, `/api/matches/:id` | | list; full state |
| `GET /api/matches/:id/balls?since=` | | every ball after seq |
| `POST /api/matches/:id/predictions` | fan | `{innings,over,bucket}`; 409 if locked or duplicate |
| `GET /api/matches/:id/leaderboard` | optional | |
| `GET`/`POST /api/matches/:id/chat` | POST needs login | 429 over 5 per 10 s, 422 if abusive |
| `POST /api/matches/:id/ask` | optional | `{answer,grounded,intent}` |
| `POST /api/matches/:id/simulate` | admin | `{action:"ball"\|"pause"\|"resume",count,seconds}` |
| `WS /ws?matchId=demo&since=` | | messages: `ball`, `commentary`, `chat`, `leaderboard`, `summary` |

## Design decisions

**Rules.** Overs are numbered from 1. Any over of the current game that has not started can be predicted (the UI offers the next one). An over cut short by the end of an innings is scored on the runs made. "Next bucket" means an adjacent bucket.

**History.** The demo loops forever, so only the last 20 games (`RETAIN_GAMES`) are kept. `since` returns every retained ball after that seq.

**Missed balls.** A ball is stored before it is published. Each socket tracks the last seq sent. On reconnect the client passes `since`; the hub queues live balls behind a database backfill, so delivery stays ordered with no gaps or duplicates. The same gap check repairs a lost Redis message.

**No invented stats.** The LLM never writes an answer. Rules (or the LLM, for unusual phrasing) pick an intent from a fixed list and code computes the reply from stored balls. Out-of-scope questions are refused. AI commentary and summaries are discarded if they contain a number that is not in their source facts. This checks numbers only, not every claim in the prose.

**Commentary never blocks.** Balls go out at once with template text. AI lines are generated in small batches and replace it a few seconds later. To stay inside free quotas, not every ball gets an AI line (backlog is dropped and a daily cap applies); the template remains.

**Prediction lock.** The lock check and insert are one SQL statement; a unique constraint blocks duplicates.

## What breaks first at 100,000 fans

1. **WebSocket fan-out on one process** (memory, file descriptors, CPU per send). Run many stateless hubs behind a load balancer with `REDIS_URL`.
2. **HTTP refetches**: the web client reloads match state after each ball, about 40,000 requests per second. Fix first: send the scoreboard in the ball message, or cache the state per seq.
3. **Reconnect storms** after a deploy: jittered backoff helps; keep recent balls in memory or Redis so replay does not hit Postgres.
4. **Chat fan-out** grows with senders × viewers: split into rooms and sample messages.
5. **LLM quotas**: commentary cost is per ball, not per fan, but moderation and Ask scale with users and need paid limits and caching.

## Scaling demo

`docker compose up --build` starts two instances (ports 3001, 3002) with Postgres and Redis. One holds the leader lock and runs the simulator; if it dies the other takes over within about 8 seconds.

## Bonus

Wicket push notifications (at most one a minute), installable PWA with offline scorecard, voice "Ask the match" (browsers with speech recognition).
