/** Pure cricket rules. No I/O, so every number on screen and in AI answers is unit-testable. */

export const BUCKETS = ['0-5', '6-10', '11+'];
export const bucketFor = (runs) => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');
export function pointsFor(predicted, actual) {
  const distance = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual));
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}

export const isLegal = (b) => b.extraType !== 'wide' && b.extraType !== 'noball';
export const ballRuns = (b) => b.runs + b.extras;
export const oversText = (legal) => `${Math.floor(legal / 6)}.${legal % 6}`;
const rate = (runs, legal) => (legal ? Math.round((runs * 600) / legal) / 100 : 0);

const bowlerConceded = (b) => b.runs + (b.extraType === 'wide' || b.extraType === 'noball' ? b.extras : 0);
const bowlerGetsWicket = (w) => w && w.kind !== 'run out';

/** Full scorecard for one innings, computed from its balls in seq order. */
export function scorecard(balls) {
  const batting = new Map();
  const bowling = new Map();
  let runs = 0, wickets = 0, legal = 0, fours = 0, sixes = 0, partnershipRuns = 0, partnershipBalls = 0;
  let lastWicket = null;
  const extras = { total: 0, wide: 0, noball: 0, bye: 0, legbye: 0 };
  const bat = (name) => {
    if (!batting.has(name)) batting.set(name, { name, runs: 0, balls: 0, fours: 0, sixes: 0, out: null });
    return batting.get(name);
  };
  for (const b of balls) {
    const striker = bat(b.batter);
    bat(b.nonStriker);
    if (!bowling.has(b.bowler)) bowling.set(b.bowler, { name: b.bowler, legal: 0, runs: 0, wickets: 0 });
    const bowler = bowling.get(b.bowler);
    runs += ballRuns(b);
    partnershipRuns += ballRuns(b);
    if (b.extraType) { extras.total += b.extras; extras[b.extraType] += b.extras; }
    if (isLegal(b)) { legal++; bowler.legal++; partnershipBalls++; }
    if (b.extraType !== 'wide') striker.balls++;
    striker.runs += b.runs;
    if (b.runs === 4) { striker.fours++; fours++; }
    if (b.runs === 6) { striker.sixes++; sixes++; }
    bowler.runs += bowlerConceded(b);
    if (b.wicket) {
      wickets++;
      if (bowlerGetsWicket(b.wicket)) bowler.wickets++;
      bat(b.wicket.player).out = bowlerGetsWicket(b.wicket) ? `${b.wicket.kind} b ${b.bowler}` : 'run out';
      lastWicket = { player: b.wicket.player, kind: b.wicket.kind, bowler: b.bowler, score: runs, wickets, overs: oversText(legal) };
      partnershipRuns = 0; partnershipBalls = 0;
    }
  }
  return {
    runs, wickets, legalBalls: legal, overs: oversText(legal), runRate: rate(runs, legal), fours, sixes, extras,
    partnership: { runs: partnershipRuns, balls: partnershipBalls }, lastWicket,
    batting: [...batting.values()].map((p) => ({ ...p, strikeRate: p.balls ? Math.round((p.runs * 10000) / p.balls) / 100 : 0 })),
    bowling: [...bowling.values()].map((p) => ({ ...p, overs: oversText(p.legal), economy: rate(p.runs, p.legal) })),
  };
}

export function templateCommentary(b) {
  const head = `${b.bowler} to ${b.batter}: `;
  if (b.wicket) return `${head}OUT! ${b.wicket.player} is ${b.wicket.kind}.`;
  if (b.extraType === 'wide') return `${head}wide ball, ${b.extras} added.`;
  if (b.extraType === 'noball') return `${head}no-ball${b.runs ? `, and ${b.runs} off the bat` : ''}.`;
  if (b.extraType) return `${head}${b.extras} ${b.extraType === 'bye' ? 'bye' : 'leg bye'}${b.extras > 1 ? 's' : ''}.`;
  if (b.runs === 6) return `${head}SIX! Launched over the rope.`;
  if (b.runs === 4) return `${head}FOUR! Finds the boundary.`;
  if (b.runs === 0) return `${head}no run.`;
  return `${head}${b.runs} run${b.runs > 1 ? 's' : ''}.`;
}

/** True only if every number in `text` also appears in the allowed facts. */
export function numbersGrounded(text, facts) {
  const nums = (s) => String(s).match(/\d+(\.\d+)?/g) || [];
  const allowed = new Set(nums(JSON.stringify(facts)));
  const words = /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|hundred|century)\b/gi;
  const spoken = (text.match(words) || []).filter((w) => !/^(one|four|six)$/i.test(w));
  return spoken.length === 0 && nums(text).every((n) => allowed.has(n));
}
