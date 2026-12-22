import { parseJson } from './llm.js';
import { scorecard, numbersGrounded, ballRuns } from './cricket.js';

const COMMENTARY_SYSTEM = `You are a lively cricket commentator. For each ball write exactly one sentence, under 120 characters.
Use only the facts given for that ball. Never mention averages, totals, records or any number not in that ball's facts.
Reply with only a JSON array: [{"seq":1,"text":"..."}].`;

const facts = (b) => ({ seq: b.seq, batter: b.batter, bowler: b.bowler, runsOffBat: b.runs, extra: b.extraType, extraRuns: b.extras,
  wicket: b.wicket && { how: b.wicket.kind, who: b.wicket.player } });

export function createAi({ db, bus, llm, config, hasViewers }) {
  let queue = [], busy = false, day = '', used = 0;

  async function flush() {
    if (busy || queue.length < config.commentaryBatch) return;
    const batch = queue.splice(0, config.commentaryBatch);
    queue = queue.slice(-config.commentaryBatch); // drop backlog; templates already cover it
    const today = new Date().toISOString().slice(0, 10);
    if (today !== day) { day = today; used = 0; }
    if (used++ >= config.commentaryDailyCap) return;
    busy = true;
    try {
      const out = parseJson((await llm.complete(COMMENTARY_SYSTEM, JSON.stringify(batch.map(facts)), { timeoutMs: 6000, maxTokens: 900 })) || '');
      for (const item of Array.isArray(out) ? out : []) {
        const ball = batch.find((b) => b.seq === item.seq);
        const text = String(item.text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
        if (!ball || !text || !numbersGrounded(text, facts(ball))) continue;
        Object.assign(ball, { commentary: text, commentarySource: 'ai' });
        await db.query('UPDATE balls SET data=$1 WHERE match_id=$2 AND seq=$3', [JSON.stringify(ball), ball.matchId, ball.seq]);
        await bus.publish({ type: 'commentary', matchId: ball.matchId, seq: ball.seq, text });
      }
    } finally { busy = false; }
  }

  async function summarise(last) {
    const rows = await db.query('SELECT data FROM balls WHERE match_id=$1 AND game=$2 AND innings=$3 ORDER BY seq', [last.matchId, last.game, last.innings]);
    const balls = rows.map((r) => r.data);
    const card = scorecard(balls);
    const best = [...card.batting].sort((a, b) => b.runs - a.runs)[0];
    const bowler = [...card.bowling].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
    const overs = new Map();
    for (const b of balls) overs.set(b.over, (overs.get(b.over) || 0) + ballRuns(b));
    const [overNo, overRuns] = [...overs].sort((a, b) => b[1] - a[1])[0];
    const highlights = [
      `${best.name} top-scored with ${best.runs} off ${best.balls}.`,
      `${bowler.name} took ${bowler.wickets} for ${bowler.runs} in ${bowler.overs} overs.`,
      `Over ${overNo} was the biggest, with ${overRuns} runs.`,
    ];
    let text = `${last.battingTeam} finished on ${card.runs}/${card.wickets} in ${card.overs} overs.`;
    let source = 'template';
    if (llm.enabled) {
      const data = { total: text, highlights };
      const out = await llm.complete('Write a two sentence cricket innings summary using only these facts and numbers.', JSON.stringify(data));
      if (out && numbersGrounded(out, data)) { text = out; source = 'ai'; }
    }
    const summary = { type: 'summary', matchId: last.matchId, game: last.game, innings: last.innings, text, highlights, source };
    await db.query('INSERT INTO summaries (match_id, game, innings, data) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [last.matchId, last.game, last.innings, JSON.stringify(summary)]);
    await bus.publish(summary);
  }

  return {
    onBall(ball) {
      if (llm.enabled && hasViewers()) { queue.push({ ...ball }); flush().catch((e) => console.warn('commentary', e.message)); }
      if (ball.inningsComplete) summarise(ball).catch((e) => console.warn('summary', e.message));
    },
  };
}
