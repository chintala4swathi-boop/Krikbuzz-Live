// Usage: node scripts/load-test.js https://your-app.example.com [clients] [seconds]
import WebSocket from 'ws';

const [base = 'http://localhost:3000', clients = '50', seconds = '20'] = process.argv.slice(2);
const url = `${base.replace(/^http/, 'ws')}/ws?matchId=demo`;
const arrivals = new Map(); // seq -> receive times
const perClient = [];
let errors = 0;

const sockets = Array.from({ length: Number(clients) }, (_, i) => {
  const seqs = (perClient[i] = []);
  const ws = new WebSocket(url);
  ws.on('error', () => errors++);
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.type !== 'ball') return;
    seqs.push(m.seq);
    if (!arrivals.has(m.seq)) arrivals.set(m.seq, []);
    arrivals.get(m.seq).push(Date.now());
  });
  return ws;
});

setTimeout(() => {
  sockets.forEach((ws) => ws.close());
  // Ignore the first and last ball, which may straddle connect/close.
  const full = [...arrivals.entries()].sort((a, b) => a[0] - b[0]).slice(1, -1);
  const spread = Math.max(0, ...full.map(([, t]) => Math.max(...t) - Math.min(...t)));
  const missed = full.reduce((n, [, t]) => n + (sockets.length - t.length), 0);
  const unordered = perClient.filter((s) => s.some((v, i) => i && v !== s[i - 1] + 1)).length;
  console.log({ clients: sockets.length, ballsChecked: full.length, worstSpreadMs: spread, missed, unorderedClients: unordered, errors });
  const ok = full.length > 0 && !missed && !unordered && !errors && spread < 1000;
  console.log(ok ? 'PASS' : 'FAIL');
  process.exit(ok ? 0 : 1);
}, Number(seconds) * 1000);
