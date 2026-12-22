import test from 'node:test';
import assert from 'node:assert/strict';
import { bucketFor, pointsFor, scorecard, numbersGrounded } from '../src/cricket.js';
import { nextBall, newState } from '../src/simulator.js';
import { ask, REFUSAL } from '../src/ask.js';
import { locallyAbusive } from '../src/moderation.js';

const ball = (o) => ({ innings: 1, over: 1, batter: 'Arjun Rao', nonStriker: 'Kabir Shah', bowler: 'Deepak Chauhan',
  battingTeam: 'Mumbai Mavericks', runs: 0, extras: 0, extraType: null, wicket: null, ...o });
const noLlm = { enabled: false };

test('buckets and points', () => {
  assert.deepEqual([0, 5, 6, 10, 11].map(bucketFor), ['0-5', '0-5', '6-10', '6-10', '11+']);
  assert.equal(pointsFor('6-10', '6-10'), 10);
  assert.equal(pointsFor('0-5', '6-10'), 3);
  assert.equal(pointsFor('0-5', '11+'), 0);
});

test('wides and no-balls add runs but not legal balls', () => {
  const c = scorecard([ball({ extraType: 'wide', extras: 1 }), ball({ extraType: 'noball', extras: 1, runs: 4 }),
    ball({ runs: 2 }), ball({ extraType: 'legbye', extras: 1 }), ball({ wicket: { kind: 'run out', player: 'Arjun Rao' } })]);
  assert.equal(c.runs, 9);
  assert.equal(c.overs, '0.3');
  assert.equal(c.runRate, 18);
  assert.equal(c.bowling[0].runs, 8);
  assert.equal(c.bowling[0].wickets, 0);
  assert.equal(c.batting[0].balls, 4);
});

test('simulator: a whole match stays consistent with the scorecard', () => {
  let seed = 7;
  const rng = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  let state = newState();
  const balls = [];
  while (!state.done) { const n = nextBall(state, rng); balls.push(n.ball); state = n.state; }
  balls.forEach((b, i) => assert.equal(b.seq, i + 1));
  for (const n of [1, 2]) {
    const own = balls.filter((b) => b.innings === n);
    const card = scorecard(own);
    assert.equal(card.runs, own.at(-1).total);
    assert.equal(card.wickets, own.at(-1).wickets);
    assert.ok(card.legalBalls <= 120 && card.wickets <= 10);
  }
  const after = nextBall(state, rng);
  assert.equal(after.ball.game, 2);
  assert.equal(after.ball.seq, balls.length + 1);
});

test('ask answers from data and refuses the rest', async () => {
  const balls = [ball({ runs: 4 }), ball({ runs: 6 })];
  assert.match((await ask('Who is the top scorer?', balls, noLlm)).answer, /Arjun Rao with 10 off 2/);
  for (const q of ['Who will win?', 'What is his IPL career average?', 'What did Kohli score?', 'What is the weather?']) {
    assert.equal((await ask(q, balls, noLlm)).answer, REFUSAL, q);
  }
});

test('a lying LLM cannot put a number into an answer', async () => {
  const liar = { enabled: true, complete: async () => '{"intent":"score","answer":"999/0"}' };
  const { answer } = await ask('give me the latest situation', [ball({ runs: 4 })], liar);
  assert.match(answer, /4\/0/);
  assert.doesNotMatch(answer, /999/);
});

test('commentary with invented numbers is rejected', () => {
  const facts = { runsOffBat: 4 };
  assert.ok(numbersGrounded('Cracking shot for 4!', facts));
  assert.ok(!numbersGrounded('That brings up his 50!', facts));
  assert.ok(!numbersGrounded('A superb fifty!', facts));
});

test('local moderation', () => {
  for (const bad of ['you IDIOT', 'id1ot', 'f u c k', 'go die']) assert.ok(locallyAbusive(bad), bad);
  for (const ok of ['what a shot', 'classic cover drive', 'Scunthorpe fans']) assert.ok(!locallyAbusive(ok), ok);
});

test('natural phrasings work; unknown names do not', async () => {
  const balls = [ball({ runs: 4 })];
  for (const q of ["What's the score?", 'How many runs has Arjun Rao made?', 'Who is the top scorer so far?', 'What happened in the last over?',
    'Who has the most wickets?', 'How many sixes have they hit?', 'What is the run rate?', "Who's bowling?", 'What is the target?']) {
    assert.notEqual((await ask(q, balls, noLlm)).answer, REFUSAL, q);
  }
  for (const q of ['what did kohli score', "What is Dhoni's score?", 'score of India']) assert.equal((await ask(q, balls, noLlm)).answer, REFUSAL, q);
});
