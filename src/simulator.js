import { TEAMS } from './teams.js';
import { bucketFor, pointsFor, isLegal, ballRuns, scorecard, templateCommentary, BUCKETS } from './cricket.js';

export const MATCH_ID = 'demo';

export function newState(game = 1, lastSeq = 0) {
  return { game, seq: lastSeq, innings: 1, legalBalls: 0, total: 0, wickets: 0, target: null,
    striker: 0, nonStriker: 1, nextBatter: 2, done: false };
}

/** Advance the state by one delivery. Pure apart from the injected rng. */
export function nextBall(prev, rng = Math.random, maxOvers = 20) {
  const s = prev.done ? newState(prev.game + 1, prev.seq) : { ...prev };
  const battingTeam = TEAMS[(s.innings - 1 + s.game - 1) % 2];
  const bowlingTeam = TEAMS[(s.innings + s.game - 1) % 2];
  const overIdx = Math.floor(s.legalBalls / 6);
  const b = {
    type: 'ball', matchId: MATCH_ID, seq: ++s.seq, game: s.game, innings: s.innings,
    over: overIdx + 1, ball: (s.legalBalls % 6) + 1,
    battingTeam: battingTeam.name, bowlingTeam: bowlingTeam.name,
    batter: battingTeam.players[s.striker], nonStriker: battingTeam.players[s.nonStriker],
    bowler: bowlingTeam.players[6 + (overIdx % 5)],
    runs: 0, extras: 0, extraType: null, wicket: null,
  };
  const r = rng();
  if (r < 0.035) { b.extraType = 'wide'; b.extras = 1; }
  else if (r < 0.045) { b.extraType = 'noball'; b.extras = 1; b.runs = rng() < 0.5 ? 0 : 1; }
  else if (r < 0.065) { b.extraType = 'legbye'; b.extras = 1; }
  else if (r < 0.07) { b.extraType = 'bye'; b.extras = 1; }
  else if (r < 0.12) {
    const kinds = ['bowled', 'caught', 'caught', 'caught', 'lbw', 'run out', 'stumped'];
    b.wicket = { kind: kinds[Math.floor(rng() * kinds.length)], player: b.batter };
  } else {
    const x = rng();
    b.runs = x < 0.35 ? 0 : x < 0.68 ? 1 : x < 0.76 ? 2 : x < 0.77 ? 3 : x < 0.91 ? 4 : 6;
  }

  s.total += ballRuns(b);
  if (isLegal(b)) s.legalBalls++;
  if (b.wicket) {
    s.wickets++;
    if (s.wickets < 10) s.striker = s.nextBatter++;
  }
  const running = b.extraType === 'bye' || b.extraType === 'legbye' ? b.extras : b.runs;
  if (running % 2 === 1) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
  const overDone = isLegal(b) && s.legalBalls % 6 === 0;
  if (overDone) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];

  const inningsOver = s.wickets >= 10 || s.legalBalls >= maxOvers * 6 || (s.target !== null && s.total >= s.target);
  Object.assign(b, { total: s.total, wickets: s.wickets, legalBalls: s.legalBalls, target: s.target,
    maxOvers, overComplete: overDone || inningsOver, inningsComplete: inningsOver });
  b.commentary = templateCommentary(b);
  b.commentarySource = 'template';
  b.ts = new Date().toISOString();

  if (inningsOver) {
    if (s.innings === 1) {
      Object.assign(s, { innings: 2, target: s.total + 1, total: 0, wickets: 0, legalBalls: 0, striker: 0, nonStriker: 1, nextBatter: 2 });
    } else s.done = true;
  }
  return { ball: b, state: s };
}

export function createSimulator({ db, bus, config, rng = Math.random, onBall = () => {} }) {
  let state = newState();
  let timer = null;
  let chain = Promise.resolve();

  /** Rebuild state from storage, so a restart (or a new leader) continues the same match. */
  async function load() {
    const [last] = await db.query('SELECT game FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT 1', [MATCH_ID]);
    if (!last) { state = newState(); return; }
    const rows = await db.query('SELECT data FROM balls WHERE match_id=$1 AND game=$2 ORDER BY seq', [MATCH_ID, last.game]);
    const balls = rows.map((r) => r.data);
    const tail = balls.at(-1);
    const innings = balls.filter((b) => b.innings === tail.innings);
    const card = scorecard(innings);
    const team = TEAMS[(tail.innings - 1 + tail.game - 1) % 2].players;
    let striker = team.indexOf(tail.batter), nonStriker = team.indexOf(tail.nonStriker);
    let nextBatter = Math.min(card.wickets + 2, 11);
    if (tail.wicket && card.wickets < 10) striker = nextBatter - 1;
    const running = tail.extraType === 'bye' || tail.extraType === 'legbye' ? tail.extras : tail.runs;
    if (running % 2 === 1) [striker, nonStriker] = [nonStriker, striker];
    if (tail.overComplete) [striker, nonStriker] = [nonStriker, striker];
    state = { game: tail.game, seq: tail.seq, innings: tail.innings, legalBalls: card.legalBalls, total: card.runs,
      wickets: card.wickets, target: tail.target, striker, nonStriker, nextBatter, done: false };
    if (tail.inningsComplete) {
      if (tail.innings === 1) Object.assign(state, { innings: 2, target: card.runs + 1, total: 0, wickets: 0, legalBalls: 0, striker: 0, nonStriker: 1, nextBatter: 2 });
      else state.done = true;
    }
  }

  async function scoreOver(b) {
    const rows = await db.query('SELECT data FROM balls WHERE match_id=$1 AND game=$2 AND innings=$3 AND over_no=$4',
      [MATCH_ID, b.game, b.innings, b.over]);
    const actual = bucketFor(rows.reduce((sum, r) => sum + ballRuns(r.data), 0));
    for (const bucket of BUCKETS) {
      await db.query(`UPDATE predictions SET points=$1 WHERE match_id=$2 AND game=$3 AND innings=$4 AND over_no=$5 AND bucket=$6 AND points IS NULL`,
        [pointsFor(bucket, actual), MATCH_ID, b.game, b.innings, b.over, bucket]);
    }
    await bus.publish({ type: 'leaderboard', matchId: MATCH_ID, game: b.game, innings: b.innings, over: b.over, actual });
  }

  async function stepNow() {
    const [{ max }] = await db.query('SELECT COALESCE(MAX(seq),0)::int AS max FROM balls WHERE match_id=$1', [MATCH_ID]);
    if (max !== state.seq) await load(); // another instance bowled (admin simulate / failover)
    const { ball, state: next } = nextBall(state, rng, config.oversPerInnings);
    // Store first, publish second: anything a fan has seen can always be replayed.
    await db.query('INSERT INTO balls (match_id, seq, game, innings, over_no, data) VALUES ($1,$2,$3,$4,$5,$6)',
      [MATCH_ID, ball.seq, ball.game, ball.innings, ball.over, JSON.stringify(ball)]);
    state = next;
    // The loop never ends, so keep only recent games: replays stay small and the free database stays free.
    if (ball.innings === 1 && ball.over === 1 && ball.game > config.retainGames) {
      await db.query('DELETE FROM balls WHERE match_id=$1 AND game<=$2', [MATCH_ID, ball.game - config.retainGames]);
      await db.query('DELETE FROM summaries WHERE match_id=$1 AND game<=$2', [MATCH_ID, ball.game - config.retainGames]);
    }
    await bus.publish(ball);
    if (ball.overComplete) await scoreOver(ball);
    Promise.resolve(onBall(ball)).catch((e) => console.error('onBall', e.message));
    return ball;
  }
  const step = () => {
    const result = chain.then(stepNow);
    chain = result.catch(() => {});
    return result;
  };

  const paused = async () => {
    const [row] = await db.query(`SELECT value FROM settings WHERE key='pausedUntil'`);
    return row && Number(row.value) > Date.now();
  };

  return {
    load, step,
    async start() {
      await load();
      const tick = async () => {
        const began = Date.now();
        try { if ((await bus.isLeader()) && !(await paused())) await step(); }
        catch (e) { console.error('simulator', e.message); }
        if (timer !== null) timer = setTimeout(tick, Math.max(0, config.ballMs - (Date.now() - began)));
      };
      timer = setTimeout(tick, 0);
    },
    async stop() { clearTimeout(timer); timer = null; await chain; },
  };
}
