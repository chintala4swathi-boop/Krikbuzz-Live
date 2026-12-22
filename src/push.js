import * as webpush from 'web-push';

/** Web push for wickets. VAPID keys are generated once and kept in the database. */
export async function createPush(db, subject) {
  const fresh = JSON.stringify(webpush.generateVAPIDKeys());
  await db.query(`INSERT INTO settings (key,value) VALUES ('vapid',$1) ON CONFLICT DO NOTHING`, [fresh]);
  const [row] = await db.query(`SELECT value FROM settings WHERE key='vapid'`);
  const keys = JSON.parse(row.value);
  webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
  let lastSent = 0;
  return {
    publicKey: keys.publicKey,
    async subscribe(sub) {
      await db.query('INSERT INTO push_subs (endpoint,data) VALUES ($1,$2) ON CONFLICT (endpoint) DO UPDATE SET data=$2',
        [sub.endpoint, JSON.stringify(sub)]);
    },
    async onBall(b) {
      if (!b.wicket || Date.now() - lastSent < 60000) return;
      lastSent = Date.now();
      const body = `${b.wicket.player} ${b.wicket.kind}. ${b.battingTeam} ${b.total}/${b.wickets}`;
      for (const { data } of await db.query('SELECT data FROM push_subs LIMIT 1000')) {
        webpush.sendNotification(data, JSON.stringify({ title: 'Wicket!', body }), { TTL: 60 }).catch(async (e) => {
          if (e.statusCode === 404 || e.statusCode === 410) await db.query('DELETE FROM push_subs WHERE endpoint=$1', [data.endpoint]);
        });
      }
    },
  };
}

// Only real push services, so a subscription can't make the server call arbitrary hosts.
export const validSubscription = (s) => {
  try {
    const { protocol, hostname } = new URL(s.endpoint);
    return protocol === 'https:' && /(^|\.)(googleapis\.com|mozilla\.com|windows\.com|apple\.com)$/.test(hostname) && !!s.keys?.p256dh && !!s.keys?.auth;
  } catch { return false; }
};
