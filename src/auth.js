import crypto from 'node:crypto';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';

const scrypt = promisify(crypto.scrypt);

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(password, salt, 64)).toString('hex')}`;
}
export async function checkPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  return crypto.timingSafeEqual(await scrypt(password, Buffer.from(salt, 'hex'), 64), Buffer.from(hash, 'hex'));
}
export const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });
export const issueToken = (u, secret) => jwt.sign({ sub: String(u.id) }, secret, { algorithm: 'HS256', expiresIn: '7d' });

/** The role is read from the database on every request, never trusted from the client. */
export function authMiddleware(db, secret, { role, optional = false } = {}) {
  return async (req, res, next) => {
    try {
      const token = (req.headers.authorization || '').match(/^Bearer (.+)$/)?.[1];
      if (token) {
        try {
          const { sub } = jwt.verify(token, secret, { algorithms: ['HS256'] });
          [req.user] = await db.query('SELECT id,email,name,role FROM users WHERE id=$1', [Number(sub)]);
        } catch (e) { if (!/jwt|token|signature/i.test(e.message)) throw e; }
      }
      if (!req.user && !optional) return res.status(401).json({ error: 'Please log in' });
      if (role && req.user.role !== role) return res.status(403).json({ error: 'Admin only' });
      next();
    } catch (e) { next(e); }
  };
}

export async function ensureAdmin(db, email, password) {
  if (!email || !password) return;
  await db.query(`INSERT INTO users (email,name,password_hash,role) VALUES ($1,'Admin',$2,'admin')
    ON CONFLICT (email) DO UPDATE SET role='admin', password_hash=$2`, [email.toLowerCase(), await hashPassword(password)]);
}
