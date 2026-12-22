import { WebSocketServer } from 'ws';

const MAX_BUFFERED = 1_000_000;
const PAGE = 500;

/**
 * Fan-out with per-client ordering. Each socket remembers the last seq it was sent;
 * any gap (reconnect, or a missed pub/sub message) is filled from the database first.
 */
export function createHub({ server, bus, db, matchExists }) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });
  const rooms = new Map();

  const send = (ws, data) => {
    if (ws.readyState !== 1) return;
    if (ws.bufferedAmount > MAX_BUFFERED) return ws.terminate(); // slow client: it reconnects and replays
    ws.send(data);
  };

  async function backfill(ws) {
    for (;;) {
      const rows = await db.query('SELECT data FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq LIMIT $3', [ws.matchId, ws.lastSeq, PAGE]);
      if (ws.readyState !== 1) return;
      for (const { data } of rows) { send(ws, JSON.stringify(data)); ws.lastSeq = data.seq; }
      if (rows.length < PAGE) return;
      while (ws.bufferedAmount > MAX_BUFFERED / 2 && ws.readyState === 1) await new Promise((r) => setTimeout(r, 20));
    }
  }
  const enqueue = (ws, task) => {
    ws.pending++;
    ws.queue = ws.queue.then(task).catch((e) => { console.error('ws', e.message); ws.terminate(); }).finally(() => ws.pending--);
  };

  function deliverBall(ws, ball, raw) {
    // Fast path: in order and nothing queued.
    if (ws.pending === 0 && (ws.lastSeq === null || ball.seq === ws.lastSeq + 1)) { ws.lastSeq = ball.seq; return send(ws, raw); }
    enqueue(ws, async () => {
      if (ws.lastSeq !== null && ball.seq <= ws.lastSeq) return;
      if (ws.lastSeq !== null && ball.seq > ws.lastSeq + 1) return backfill(ws);
      ws.lastSeq = ball.seq; send(ws, raw);
    });
  }

  bus.subscribe((msg) => {
    const raw = JSON.stringify(msg); // serialise once per message, not once per client
    for (const ws of rooms.get(msg.matchId) || []) {
      if (msg.type === 'ball') deliverBall(ws, msg, raw);
      else send(ws, raw);
    }
  });

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://x');
    const matchId = url.searchParams.get('matchId');
    if (!matchExists(matchId)) return ws.close(1008, 'unknown match');
    const since = url.searchParams.get('since');
    const parsed = since === null || since === '' ? null : Number(since);
    Object.assign(ws, { matchId, alive: true, pending: 0, queue: Promise.resolve(),
      lastSeq: Number.isInteger(parsed) && parsed >= 0 ? Math.min(parsed, 2 ** 31 - 1) : null });
    if (!rooms.has(matchId)) rooms.set(matchId, new Set());
    if (ws.lastSeq !== null) enqueue(ws, () => backfill(ws));
    rooms.get(matchId).add(ws);
    ws.on('pong', () => (ws.alive = true));
    ws.on('error', () => ws.terminate());
    ws.on('close', () => rooms.get(matchId).delete(ws));
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate();
      else { ws.alive = false; ws.ping(); }
    }
  }, 30000);

  return {
    count: () => wss.clients.size,
    close() { clearInterval(heartbeat); for (const ws of wss.clients) ws.terminate(); wss.close(); },
  };
}
