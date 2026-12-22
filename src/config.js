import crypto from 'node:crypto';

const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export function loadConfig(overrides = {}) {
  const production = env.NODE_ENV === 'production';
  if (production && !env.JWT_SECRET) throw new Error('JWT_SECRET is required in production');
  if (production && !env.DATABASE_URL) throw new Error('DATABASE_URL is required in production');
  return {
    port: num(env.PORT, 3000),
    databaseUrl: env.DATABASE_URL || '',
    dataDir: env.DATA_DIR ?? '.data',
    redisUrl: env.REDIS_URL || '',
    jwtSecret: env.JWT_SECRET || crypto.randomBytes(32).toString('hex'),
    adminEmail: env.ADMIN_EMAIL || '',
    adminPassword: env.ADMIN_PASSWORD || '',
    ballMs: Math.min(num(env.BALL_INTERVAL_MS, 2500), 2900),
    simulate: env.SIMULATOR !== 'off',
    retainGames: num(env.RETAIN_GAMES, 20),
    oversPerInnings: num(env.OVERS, 20),
    commentaryBatch: num(env.COMMENTARY_BATCH, 3),
    commentaryDailyCap: num(env.COMMENTARY_DAILY_CAP, 700),
    groqKey: env.GROQ_API_KEY || '',
    groqModel: env.GROQ_MODEL || 'openai/gpt-oss-20b',
    geminiKey: env.GEMINI_API_KEY || '',
    geminiModel: env.GEMINI_MODEL || 'gemini-flash-lite-latest',
    vapidSubject: env.VAPID_SUBJECT || 'mailto:admin@example.com',
    ...overrides,
  };
}
