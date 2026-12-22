import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createDb } from './db.js';
import { createBus } from './bus.js';
import { createHub } from './hub.js';
import { createLlm } from './llm.js';
import { createAi } from './ai.js';
import { createPush, validSubscription } from './push.js';
import { createSimulator, MATCH_ID } from './simulator.js';
import { isAbusive } from './moderation.js';
import { ask } from './ask.js';
import { TEAMS } from './teams.js';
import { BUCKETS, scorecard, oversText } from './cricket.js';
import { authMiddleware, ensureAdmin, hashPassword, checkPassword, issueToken, publicUser } from './auth.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const fail = (status, message) => Object.assign(new Error(message), { status, expose: true });
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

export async function createApp(config, deps = {}) {
  const db = await createDb(config);
  const bus = await createBus(config.redisUrl);
  const llm = deps.llm || createLlm(config);
  await ensureAdmin(db, config.adminEmail, config.adminPassword);
  const push = await createPush(db, config.vapidSubject);

  const app = express();
  const server = http.createServer(app);
  const matchExists = (id) => id === MATCH_ID;
  const hub = createHub({ server, bus, db, matchExists });
  const ai = createAi({ db, bus, llm, config, hasViewers: () => bus.distributed || hub.count() > 0 });
  const simulator = createSimulator({ db, bus, config, onBall: (b) => { ai.onBall(b); return push.onBall(b); } });

  const auth = authMiddleware(db, config.jwtSecret);
  const maybeAuth = authMiddleware(db, config.jwtSecret, { optional: true });
  const admin = authMiddleware(db, config.jwtSecret, { role: 'admin' });
  const limit = (name, max, windowMs, keyOf = (req) => req.user?.id ?? req.ip) => wrap(async (req, _res, next) => {
    if (!(await bus.allow(`${name}:${keyOf(req)}`, max, windowMs))) throw fail(429, 'Too many requests, slow down');
    next();
  });

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:",
    });
    next();
  });
  app.use(express.json({ limit: '10kb' }));

  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

  app.post('/api/auth/signup', limit('signup', 100, 60000), wrap(async (req, res) => {
    const { email, password, name } = req.body || {};
    if (typeof email !== 'string' || email.length > 200 || !/^\S+@\S+\.\S+$/.test(email)) throw fail(400, 'Enter a valid email');
    if (typeof password !== 'string' || password.length < 6 || password.length > 200) throw fail(400, 'Password must be 6 to 200 characters');
    if (typeof name !== 'string' || !name.trim() || name.length > 40) throw fail(400, 'Name must be 1 to 40 characters');
    if (await isAbusive(name, llm)) throw fail(422, 'Please choose a different name');
    // Role is never taken from the request: every signup is a fan.
    const [user] = await db.query(`INSERT INTO users (email,name,password_hash) VALUES ($1,$2,$3)
      ON CONFLICT (email) DO NOTHING RETURNING id,email,name,role`, [email.toLowerCase(), name.trim(), await hashPassword(password)]);
    if (!user) throw fail(409, 'That email is already registered');
    res.status(201).json({ token: issueToken(user, config.jwtSecret), user: publicUser(user) });
  }));

  app.post('/api/auth/login', limit('login', 100, 60000),
    limit('login-email', 10, 60000, (req) => String(req.body?.email).toLowerCase().slice(0, 200)),
    wrap(async (req, res) => {
      const { email, password } = req.body || {};
      if (typeof email !== 'string' || typeof password !== 'string') throw fail(400, 'Email and password are required');
      const [user] = await db.query('SELECT * FROM users WHERE email=$1', [email.toLowerCase()]);
      if (!user || !(await checkPassword(password, user.password_hash))) throw fail(401, 'Wrong email or password');
      res.json({ token: issueToken(user, config.jwtSecret), user: publicUser(user) });
    }));

  app.get('/api/me', auth, (req, res) => res.json({ user: publicUser(req.user) }));

  const gameBalls = async () => {
    const rows = await db.query(`SELECT data FROM balls WHERE match_id=$1 AND game=(
      SELECT game FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT 1) ORDER BY seq`, [MATCH_ID]);
    return rows.map((r) => r.data);
  };

  /** What is open for prediction, derived from stored balls. */
  const predictionWindow = (balls) => {
    const last = balls.at(-1);
    if (!last || (last.innings === 2 && last.inningsComplete)) return null;
    if (last.inningsComplete) return { innings: 2, over: 1 };
    const next = last.over + 1;
    if (next <= config.oversPerInnings) return { innings: last.innings, over: next };
    return last.innings === 1 ? { innings: 2, over: 1 } : null;
  };

  async function matchState() {
    const balls = await gameBalls();
    const last = balls.at(-1);
    const innings = [...new Set(balls.map((b) => b.innings))].map((n) => {
      const own = balls.filter((b) => b.innings === n);
      return { innings: n, team: own[0].battingTeam, ...scorecard(own) };
    });
    let result = null;
    if (last?.innings === 2 && last.inningsComplete) {
      const [first, second] = innings;
      result = second.runs > first.runs ? `${second.team} won by ${10 - second.wickets} wickets`
        : second.runs === first.runs ? 'Match tied' : `${first.team} won by ${first.runs - second.runs} runs`;
    }
    return {
      id: MATCH_ID, title: `${TEAMS[0].name} vs ${TEAMS[1].name}`, status: 'live', simulated: true,
      game: last?.game ?? 1, innings, current: innings.at(-1) ?? null, target: last?.target ?? null, result,
      lastSeq: last?.seq ?? 0, predictionOpen: predictionWindow(balls), recentBalls: balls.slice(-30),
      thisOver: last ? balls.filter((b) => b.innings === last.innings && b.over === last.over) : [],
      overs: oversText(innings.at(-1)?.legalBalls ?? 0),
    };
  }

  app.get('/api/matches', wrap(async (_req, res) => {
    const m = await matchState();
    res.json({ matches: [{ id: m.id, title: m.title, status: m.status, simulated: true,
      score: m.current && { team: m.current.team, runs: m.current.runs, wickets: m.current.wickets, overs: m.current.overs } }] });
  }));

  const match = express.Router({ mergeParams: true });
  app.use('/api/matches/:id', (req, _res, next) => next(matchExists(req.params.id) ? undefined : fail(404, 'Match not found')), match);

  match.get('/', wrap(async (_req, res) => res.json(await matchState())));

  match.get('/balls', wrap(async (req, res) => {
    const since = Number(req.query.since ?? 0);
    if (!Number.isInteger(since) || since < 0 || since > 2 ** 31 - 1) throw fail(400, 'since must be a non-negative integer');
    const rows = await db.query('SELECT data FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq', [MATCH_ID, since]);
    res.json({ balls: rows.map((r) => r.data) });
  }));

  match.post('/predictions', auth, limit('predict', 30, 10000), wrap(async (req, res) => {
    const { innings, over, bucket } = req.body || {};
    if (![1, 2].includes(innings) || !Number.isInteger(over) || over < 1 || over > config.oversPerInnings || !BUCKETS.includes(bucket)) {
      throw fail(400, `Need innings 1|2, over 1-${config.oversPerInnings}, bucket ${BUCKETS.join('|')}`);
    }
    const [last] = await db.query('SELECT game, innings, data FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT 1', [MATCH_ID]);
    const finished = last && last.innings === 2 && last.data.inningsComplete;
    const game = last ? last.game + (finished ? 1 : 0) : 1;
    // One statement: the lock check and the insert cannot be separated, on any instance.
    const rows = await db.query(
      `INSERT INTO predictions (user_id, match_id, game, innings, over_no, bucket)
       SELECT $1::int, $2::text, $3::int, $4::int, $5::int, $6::text
       WHERE NOT EXISTS (SELECT 1 FROM balls WHERE match_id=$2::text AND game=$3::int
                         AND (innings > $4::int OR (innings = $4::int AND over_no >= $5::int)))
       ON CONFLICT DO NOTHING RETURNING id, innings, over_no AS over, bucket`,
      [req.user.id, MATCH_ID, game, innings, over, bucket]);
    if (rows.length) return res.status(201).json({ prediction: { ...rows[0], game } });
    const [dup] = await db.query('SELECT 1 FROM predictions WHERE user_id=$1 AND match_id=$2 AND game=$3 AND innings=$4 AND over_no=$5',
      [req.user.id, MATCH_ID, game, innings, over]);
    throw fail(409, dup ? 'You already predicted this over' : 'Predictions for this over are locked');
  }));

  match.get('/predictions', auth, wrap(async (req, res) => {
    const rows = await db.query(`SELECT game, innings, over_no AS over, bucket, points FROM predictions
      WHERE user_id=$1 AND match_id=$2 ORDER BY id DESC LIMIT 10`, [req.user.id, MATCH_ID]);
    res.json({ predictions: rows });
  }));

  match.get('/leaderboard', maybeAuth, wrap(async (req, res) => {
    const rows = await db.query(`SELECT u.id AS "userId", u.name, COALESCE(SUM(p.points),0)::int AS points,
        COUNT(p.points)::int AS played, COUNT(*) FILTER (WHERE p.points=10)::int AS correct
      FROM predictions p JOIN users u ON u.id=p.user_id WHERE p.match_id=$1
      GROUP BY u.id, u.name ORDER BY points DESC, correct DESC, u.id`, [MATCH_ID]);
    const ranked = rows.map((r, i) => ({ rank: i + 1, ...r }));
    res.json({ leaderboard: ranked.slice(0, 50), me: ranked.find((r) => r.userId === req.user?.id) ?? null });
  }));

  match.get('/chat', wrap(async (_req, res) => {
    const rows = await db.query('SELECT id, name, text, created_at AS "createdAt" FROM chat WHERE match_id=$1 ORDER BY id DESC LIMIT 50', [MATCH_ID]);
    res.json({ messages: rows.reverse() });
  }));

  match.post('/chat', auth, limit('chat', 5, 10000), wrap(async (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text || text.length > 300) throw fail(400, 'Message must be 1 to 300 characters');
    if (await isAbusive(text, llm)) throw fail(422, 'Message blocked by moderation');
    const [row] = await db.query(`INSERT INTO chat (match_id,user_id,name,text) VALUES ($1,$2,$3,$4)
      RETURNING id, name, text, created_at AS "createdAt"`, [MATCH_ID, req.user.id, req.user.name, text]);
    await bus.publish({ type: 'chat', matchId: MATCH_ID, ...row });
    res.status(201).json({ message: row });
  }));

  match.post('/ask', maybeAuth, limit('ask', 20, 60000), wrap(async (req, res) => {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (!question || question.length > 200) throw fail(400, 'Question must be 1 to 200 characters');
    res.json(await ask(question, await gameBalls(), llm));
  }));

  match.get('/summaries', wrap(async (_req, res) => {
    const rows = await db.query('SELECT data FROM summaries WHERE match_id=$1 ORDER BY game DESC, innings DESC LIMIT 2', [MATCH_ID]);
    res.json({ summaries: rows.map((r) => r.data) });
  }));

  // Admin controls: bowl balls (default 1), pause the loop for up to 5 minutes, or resume.
  match.post('/simulate', admin, wrap(async (req, res) => {
    const { action = 'ball', count = 1, seconds = 60 } = req.body || {};
    if (action === 'pause' || action === 'resume') {
      const until = action === 'pause' ? Date.now() + Math.min(Math.max(Number(seconds) || 60, 1), 300) * 1000 : 0;
      await db.query(`INSERT INTO settings (key,value) VALUES ('pausedUntil',$1) ON CONFLICT (key) DO UPDATE SET value=$1`, [String(until)]);
      return res.json({ status: action === 'pause' ? 'paused' : 'running' });
    }
    if (action !== 'ball' || !Number.isInteger(count) || count < 1 || count > 36) throw fail(400, 'Use action ball|pause|resume, count 1-36');
    const balls = [];
    for (let i = 0; i < count; i++) balls.push(await simulator.step());
    res.json({ balls });
  }));

  app.get('/api/push/key', (_req, res) => res.json({ key: push.publicKey }));
  app.post('/api/push/subscribe', auth, wrap(async (req, res) => {
    if (!validSubscription(req.body)) throw fail(400, 'Invalid subscription');
    await push.subscribe(req.body);
    res.status(201).json({ ok: true });
  }));

  app.use('/api', (_req, _res, next) => next(fail(404, 'Not found')));
  app.use(express.static(publicDir));
  app.use((err, _req, res, _next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.message });
  });

  return {
    app, server, db, simulator, hub,
    async close() {
      await simulator.stop();
      hub.close();
      await new Promise((r) => server.close(r));
      await bus.close();
      await db.close();
    },
  };
}
