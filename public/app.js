const $ = (s) => document.querySelector(s);
const API = '/api/matches/demo';
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
const store = {
  get: (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

let session = store.get('session');
let state = null, ws = null, lastSeq = 0, retry = 0, refreshTimer = null, signup = false;

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body && { 'content-type': 'application/json' }), ...(session && { authorization: `Bearer ${session.token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && session && !path.includes('/auth/')) setSession(null);
    throw new Error(data.error || 'Request failed');
  }
  return data;
}

/* ---------- live score ---------- */
const symbol = (b) => b.wicket ? 'W' : b.extraType === 'wide' ? `${b.extras}wd` : b.extraType === 'noball' ? `${b.runs + b.extras}nb`
  : b.extraType ? `${b.extras}${b.extraType === 'bye' ? 'b' : 'lb'}` : String(b.runs);
const tone = (b) => b.wicket ? 'wicket' : b.runs === 6 ? 'six' : b.runs === 4 ? 'four' : '';

function renderBoard() {
  if (!state?.current) { $('#teams').textContent = 'Waiting for the first ball…'; return; }
  const c = state.current;
  $('#teams').textContent = `${state.title} · simulated · ${c.team} batting`;
  $('#score').textContent = `${c.runs}/${c.wickets}`;
  const chase = state.target ? ` · Target ${state.target}` : '';
  $('#meta').textContent = state.result || `Overs ${c.overs} · Run rate ${c.runRate}${chase}`;
  $('#thisOver').replaceChildren(...state.thisOver.map((b) => el('li', symbol(b), `dot ${tone(b)}`)));
}

function feedItem(b) {
  const li = el('li');
  li.id = `b${b.seq}`;
  li.append(el('b', `${b.over - 1}.${b.ball}`), el('span', b.commentary));
  return li;
}
function addBall(b) {
  $('#feed').prepend(feedItem(b));
  while ($('#feed').children.length > 60) $('#feed').lastChild.remove();
  $('#feedEmpty').hidden = true;
}

function renderCard() {
  const box = $('#scorecard');
  if (!state?.innings.length) return;
  const table = (head, rows) => {
    const t = el('table');
    const tr = (cells, tag) => { const r = el('tr'); cells.forEach((c) => r.append(el(tag, c))); return r; };
    t.append(tr(head, 'th'), ...rows.map((c) => tr(c, 'td')));
    const wrap = el('div', undefined, 'table'); wrap.append(t); return wrap;
  };
  box.replaceChildren(...[...state.innings].reverse().flatMap((i) => [
    el('h2', `${i.team} ${i.runs}/${i.wickets} (${i.overs} ov)`),
    table(['Batter', 'R', 'B', '4s', '6s', 'SR'], i.batting.map((p) => [`${p.name} (${p.out || 'not out'})`, p.runs, p.balls, p.fours, p.sixes, p.strikeRate])),
    table(['Bowler', 'O', 'R', 'W', 'Econ'], i.bowling.map((p) => [p.name, p.overs, p.runs, p.wickets, p.economy])),
    el('p', `Extras ${i.extras.total}`),
  ]));
}

// The server is the source of truth for totals; refetch shortly after balls arrive.
function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(async () => { refreshTimer = null; try { await refresh(); } catch { /* reconnect handles it */ } }, 150);
}
async function refresh() {
  state = await api(API);
  store.set('match', state); // offline scorecard
  renderBoard(); renderCard(); renderPredict();
}

/* ---------- socket with replay ---------- */
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?matchId=demo&since=${lastSeq}`);
  ws.onopen = () => { retry = 0; $('#conn').textContent = '● Live'; loadChat(); scheduleRefresh(); };
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.type === 'ball') {
      if (m.seq <= lastSeq) return;
      lastSeq = m.seq;
      addBall(m); scheduleRefresh();
      if (m.wicket || m.runs >= 4 || m.overComplete) $('#announce').textContent = `${m.commentary} ${m.total} for ${m.wickets}.`;
      if (m.overComplete) $('#predictMsg').textContent = '';
    } else if (m.type === 'commentary') {
      const span = $(`#b${m.seq} span`); if (span) span.textContent = m.text;
    } else if (m.type === 'chat') addChat(m);
    else if (m.type === 'leaderboard') { loadLeaders(); loadMine(); }
    else if (m.type === 'summary') showSummary(m);
  };
  ws.onclose = () => {
    $('#conn').textContent = navigator.onLine ? '○ Reconnecting…' : '○ Offline';
    setTimeout(connect, Math.min(500 * 2 ** retry++, 8000) + Math.random() * 500); // jitter avoids a stampede
  };
}

function showSummary(s) {
  const ul = el('ul'); s.highlights.forEach((h) => ul.append(el('li', h)));
  $('#summary').replaceChildren(el('h2', `Innings ${s.innings} summary`), el('p', s.text), ul);
  $('#summary').hidden = false;
}

/* ---------- predictions ---------- */
let picks = [];
function renderPredict() {
  const open = state?.predictionOpen;
  const mine = open && picks.find((p) => p.game === state.game && p.innings === open.innings && p.over === open.over);
  $('#predictTitle').textContent = open ? `Innings ${open.innings}, over ${open.over}` : 'Predictions reopen next game';
  document.querySelectorAll('[data-bucket]').forEach((b) => {
    b.disabled = !open || !!mine;
    b.setAttribute('aria-pressed', String(mine?.bucket === b.dataset.bucket));
  });
}
async function loadMine() {
  if (!session) { picks = []; $('#mine').replaceChildren(el('li', 'Log in to predict.', 'empty')); return renderPredict(); }
  try {
    picks = (await api(`${API}/predictions`)).predictions;
    $('#mine').replaceChildren(...(picks.length
      ? picks.map((p) => el('li', `Inn ${p.innings}, over ${p.over}: ${p.bucket} → ${p.points === null ? 'pending' : `${p.points} pts`}`))
      : [el('li', 'No picks yet.', 'empty')]));
    renderPredict();
  } catch (e) { $('#mine').replaceChildren(el('li', e.message, 'empty')); }
}
async function loadLeaders() {
  try {
    const { leaderboard, me } = await api(`${API}/leaderboard`);
    const rows = leaderboard.slice(0, 20);
    if (me && me.rank > 20) rows.push(me);
    $('#leaders').replaceChildren(...(rows.length
      ? rows.map((r) => el('li', `${r.rank}. ${r.name}${r.userId === session?.user.id ? ' (you)' : ''}: ${r.points} pts`))
      : [el('li', 'No predictions yet. Be the first!', 'empty')]));
  } catch { $('#leaders').replaceChildren(el('li', 'Could not load the leaderboard.', 'empty')); }
}
document.querySelectorAll('[data-bucket]').forEach((button) => button.addEventListener('click', async () => {
  if (!session) return openAuth();
  const open = state?.predictionOpen;
  if (!open) return;
  try {
    await api(`${API}/predictions`, { ...open, bucket: button.dataset.bucket });
    $('#predictMsg').textContent = `Locked in ${button.dataset.bucket}.`;
    await loadMine(); loadLeaders();
  } catch (e) { $('#predictMsg').textContent = e.message; }
}));

/* ---------- chat ---------- */
const seen = new Set();
function addChat(m) {
  if (seen.has(m.id)) return;
  seen.add(m.id);
  $('#messages .empty')?.remove();
  const li = el('li'); li.append(el('b', `${m.name}: `), el('span', m.text));
  $('#messages').append(li);
  while ($('#messages').children.length > 100) $('#messages').firstChild.remove();
}
async function loadChat() {
  try { (await api(`${API}/chat`)).messages.forEach(addChat); } catch { $('#chatMsg').textContent = 'Could not load chat.'; }
}
$('#chatForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!session) return openAuth();
  const input = $('#chatText');
  try { await api(`${API}/chat`, { text: input.value }); input.value = ''; $('#chatMsg').textContent = ''; }
  catch (err) { $('#chatMsg').className = 'error'; $('#chatMsg').textContent = err.message; }
});

/* ---------- ask (text and voice) ---------- */
async function askQuestion(q, speak = false) {
  const li = el('li'); const a = el('p', 'Checking the scorebook…', 'empty');
  li.append(el('b', q), a); $('#answers').prepend(li);
  try {
    const { answer } = await api(`${API}/ask`, { question: q });
    a.textContent = answer; a.className = '';
    if (speak && window.speechSynthesis) speechSynthesis.speak(new SpeechSynthesisUtterance(answer));
  } catch (e) { a.textContent = e.message; }
}
$('#askForm').addEventListener('submit', (e) => { e.preventDefault(); askQuestion($('#question').value); $('#question').value = ''; });
document.querySelectorAll('.chips button').forEach((b) => b.addEventListener('click', () => askQuestion(b.textContent)));
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (Recognition) {
  $('#mic').hidden = false;
  $('#mic').addEventListener('click', () => {
    const r = new Recognition();
    r.lang = 'en-IN';
    r.onresult = (e) => askQuestion(e.results[0][0].transcript.slice(0, 200), true);
    r.onerror = () => $('#answers').prepend(el('li', 'Could not hear you. Please type instead.', 'empty'));
    r.start();
  });
}

/* ---------- auth ---------- */
function setSession(s) {
  session = s; store.set('session', s);
  $('#authBtn').textContent = s ? `Log out ${s.user.name}` : 'Log in';
  loadMine(); loadLeaders();
}
function openAuth() { $('#authMsg').textContent = ''; $('#authDialog').showModal(); }
$('#authBtn').addEventListener('click', () => (session ? setSession(null) : openAuth()));
$('#authClose').addEventListener('click', () => $('#authDialog').close());
$('#authSwitch').addEventListener('click', () => {
  signup = !signup;
  $('#nameRow').hidden = !signup;
  $('#authTitle').textContent = signup ? 'Sign up' : 'Log in';
  $('#authSwitch').textContent = signup ? 'Have an account? Log in' : 'New here? Sign up';
});
$('#authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    setSession(await api(`/api/auth/${signup ? 'signup' : 'login'}`, Object.fromEntries(new FormData(e.target))));
    $('#authDialog').close(); e.target.reset();
  } catch (err) { $('#authMsg').textContent = err.message; }
});

/* ---------- tabs (arrow keys supported) ---------- */
const tabs = [...document.querySelectorAll('[role=tab]')];
function select(tab) {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1;
    document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
  }
  tab.focus();
}
tabs.forEach((t, i) => {
  t.addEventListener('click', () => select(t));
  t.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step) select(tabs[(i + step + tabs.length) % tabs.length]);
  });
});

/* ---------- PWA and push ---------- */
async function setupPwa() {
  if (!('serviceWorker' in navigator)) return;
  await navigator.serviceWorker.register('/sw.js');
  if (!('PushManager' in window)) return;
  $('#pushBtn').hidden = false;
  $('#pushBtn').addEventListener('click', async () => {
    if (!session) return openAuth();
    try {
      if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked');
      const { key } = await api('/api/push/key');
      const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
      await api('/api/push/subscribe', sub.toJSON());
      $('#pushBtn').textContent = 'Wicket alerts are on';
    } catch (e) { $('#pushBtn').textContent = e.message; }
  });
}

async function start() {
  try {
    await refresh();
    $('#feed').replaceChildren();
    state.recentBalls.forEach(addBall);
    lastSeq = state.lastSeq;
    if (!state.recentBalls.length) $('#feedEmpty').textContent = 'No balls yet. The match starts any second.';
  } catch {
    state = store.get('match');
    if (state) { renderBoard(); renderCard(); state.recentBalls.forEach(addBall); lastSeq = state.lastSeq; }
    else $('#feedEmpty').textContent = 'Could not load the match. Retrying…';
  }
  setSession(session);
  api(`${API}/summaries`).then(({ summaries }) => summaries[0] && showSummary(summaries[0])).catch(() => {});
  connect();
  setupPwa().catch(() => {});
}
start();
