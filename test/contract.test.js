import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

let krik, base, fan, admin;

const call = async (path, { body, token } = {}) => {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const collect = (since, count) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?matchId=demo&since=${since}`);
  const got = [];
  const timer = setTimeout(() => reject(new Error(`only ${got.length}/${count}`)), 5000);
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.type !== 'ball') return;
    got.push(m.seq);
    if (got.length === count) { clearTimeout(timer); ws.close(); resolve(got); }
  });
});
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

before(async () => {
  krik = await createApp(loadConfig({ databaseUrl: process.env.TEST_DATABASE_URL || '', dataDir: '', redisUrl: '',
    adminEmail: 'admin@test.dev', adminPassword: 'adminpass1', groqKey: '', geminiKey: '' }));
  await new Promise((r) => krik.server.listen(0, r));
  base = `http://localhost:${krik.server.address().port}`;
  fan = (await call('/api/auth/signup', { body: { email: 'fan@test.dev', password: 'secret123', name: 'Fan', role: 'admin' } })).body;
  admin = (await call('/api/auth/login', { body: { email: 'admin@test.dev', password: 'adminpass1' } })).body;
});
after(() => krik.close());

test('health', async () => assert.deepEqual((await call('/api/health')).body, { status: 'ok' }));

test('auth and roles', async () => {
  assert.equal(fan.user.role, 'fan', 'role in the signup body is ignored');
  assert.equal(admin.user.role, 'admin');
  assert.equal((await call('/api/auth/login', { body: { email: 'fan@test.dev', password: 'wrong00' } })).status, 401);
  assert.equal((await call('/api/matches/demo/simulate', { body: {} })).status, 401);
  assert.equal((await call('/api/matches/demo/simulate', { body: {}, token: fan.token })).status, 403);
  assert.equal((await call('/api/matches/demo/simulate', { body: {}, token: admin.token })).status, 200);
});

test('balls since and websocket replay then live, in order', async () => {
  await call('/api/matches/demo/simulate', { body: { count: 8 }, token: admin.token });
  const { balls } = (await call('/api/matches/demo/balls?since=3')).body;
  assert.deepEqual(balls.map((b) => b.seq), range(4, 9));
  const pending = collect(2, 12);
  await call('/api/matches/demo/simulate', { body: { count: 5 }, token: admin.token });
  assert.deepEqual(await pending, range(3, 14));
});

test('predictions: one per over, locked once started, scored', async () => {
  const state = (await call('/api/matches/demo')).body;
  const pick = { ...state.predictionOpen, bucket: '6-10' };
  assert.equal((await call('/api/matches/demo/predictions', { body: pick, token: fan.token })).status, 201);
  assert.equal((await call('/api/matches/demo/predictions', { body: pick, token: fan.token })).status, 409);
  assert.equal((await call('/api/matches/demo/predictions', { body: { innings: 1, over: 1, bucket: '0-5' }, token: fan.token })).status, 409);
  await call('/api/matches/demo/simulate', { body: { count: 24 }, token: admin.token });
  const mine = (await call('/api/matches/demo/predictions', { token: fan.token })).body.predictions[0];
  assert.ok([10, 3, 0].includes(mine.points));
  assert.equal((await call('/api/matches/demo/leaderboard')).body.leaderboard[0].points, mine.points);
});

test('chat: moderation is 422, sixth message in 10s is 429', async () => {
  const send = (text) => call('/api/matches/demo/chat', { body: { text }, token: fan.token });
  assert.equal((await send('you idiot')).status, 422);
  for (let i = 0; i < 4; i++) assert.equal((await send(`come on ${i}`)).status, 201);
  assert.equal((await send('one more')).status, 429);
});

test('ask and unknown match', async () => {
  assert.match((await call('/api/matches/demo/ask', { body: { question: 'What is the score?' } })).body.answer, /\d+\/\d+/);
  assert.equal((await call('/api/matches/nope/balls')).status, 404);
});

test('AI commentary arrives after the ball; invented numbers are dropped', async () => {
  const llm = { enabled: true, complete: async (system, user) => system.includes('commentator')
    ? JSON.stringify(JSON.parse(user).map((f, i) => ({ seq: f.seq, text: i === 0 ? 'He now has 987 runs!' : 'Crisp work out there.' })))
    : null };
  const other = await createApp(loadConfig({ databaseUrl: '', dataDir: '', redisUrl: '', commentaryBatch: 2 }), { llm });
  await new Promise((r) => other.server.listen(0, r));
  const ws = new WebSocket(`ws://localhost:${other.server.address().port}/ws?matchId=demo`);
  const messages = [];
  ws.on('message', (raw) => messages.push(JSON.parse(raw)));
  await new Promise((r) => ws.on('open', r));
  await other.simulator.step();
  await other.simulator.step();
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(messages.map((m) => m.type), ['ball', 'ball', 'commentary']);
  assert.equal(messages[2].seq, 2);
  ws.close();
  await other.close();
});
