import crypto from 'crypto';

// ─── Token ───────────────────────────────────────────

function getTokenSecret() {
  return process.env.TOKEN_SECRET;
}

export function generateToken(user, expiryDays = 7) {
  const payload = JSON.stringify({
    id: user.id,
    username: user.username,
    iat: Date.now(),
    exp: Date.now() + expiryDays * 24 * 60 * 60 * 1000
  });
  const data = Buffer.from(payload).toString('base64');
  const signature = crypto.createHmac('sha256', getTokenSecret()).update(data).digest('hex');
  return `${data}.${signature}`;
}

export function verifyToken(token) {
  try {
    const [data, signature] = token.split('.');
    if (!data || !signature) return null;
    const expectedSig = crypto.createHmac('sha256', getTokenSecret()).update(data).digest('hex');
    if (!crypto.timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(expectedSig, 'hex'))) return null;
    const payload = JSON.parse(Buffer.from(data, 'base64').toString());
    if (payload.exp && Date.now() > payload.exp) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

// ─── Password ────────────────────────────────────────

export function generateSalt() {
  return crypto.randomBytes(32).toString('hex');
}

export function hashPassword(password, salt) {
  const pepper = getTokenSecret().substring(0, 16);
  return crypto.pbkdf2Sync(password, salt + pepper, 100000, 64, 'sha512').toString('hex');
}

export function hashWithLegacySalt(password) {
  const salt = 'soulquad-salt-2024';
  return crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
}

/**
 * Verify a password against a stored hash.
 * Handles both new format (per-user salt) and legacy format.
 * Uses timing-safe comparison to prevent timing attacks.
 * Returns { valid: boolean, needsUpgrade: boolean }
 */
export function verifyPassword(password, storedHash, storedSalt) {
  if (storedSalt) {
    const hash = hashPassword(password, storedSalt);
    if (timingSafeCompare(hash, storedHash)) {
      return { valid: true, needsUpgrade: false };
    }
    // Try legacy hash for backward compatibility
    const legacyHash = hashWithLegacySalt(password);
    if (timingSafeCompare(legacyHash, storedHash)) {
      return { valid: true, needsUpgrade: true };
    }
  } else {
    // Old user without salt — use legacy hash only
    const legacyHash = hashWithLegacySalt(password);
    if (timingSafeCompare(legacyHash, storedHash)) {
      return { valid: true, needsUpgrade: true };
    }
  }
  return { valid: false, needsUpgrade: false };
}

function timingSafeCompare(a, b) {
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

// ─── Validation ──────────────────────────────────────

const COMMON_PASSWORDS = ['123456', 'password', 'qwerty', 'abc123', '111111', '12345678', 'password123', 'admin123'];

/**
 * Validate password strength.
 * Returns { valid: boolean, error?: string }
 */
export function validatePassword(password) {
  if (!password || password.length < 8) {
    return { valid: false, error: '密码至少需要8个字符' };
  }
  if (password.length > 128) {
    return { valid: false, error: '密码不能超过128个字符' };
  }
  if (!(/[A-Z]/.test(password) && /[a-z]/.test(password) && /\d/.test(password))) {
    return { valid: false, error: '密码必须包含大小写字母和数字' };
  }
  if (COMMON_PASSWORDS.includes(password.toLowerCase())) {
    return { valid: false, error: '密码太简单，请使用更强的密码' };
  }
  return { valid: true };
}

// ─── Cookie Helpers ───────────────────────────────────

export function setAuthCookie(res, token, maxAgeDays = 7) {
  res.cookie('soulquad_token', token, {
    httpOnly: true,
    secure: process.env.COOKIE_SECURE === 'true',
    sameSite: 'lax',
    maxAge: maxAgeDays * 24 * 60 * 60 * 1000,
    path: '/'
  });
}

export function clearAuthCookie(res) {
  res.clearCookie('soulquad_token', { path: '/' });
}

// ─── Middleware ───────────────────────────────────────

export function authMiddleware(req, res, next) {
  // Read token from httpOnly cookie first, fallback to Authorization header
  let token = null;

  // Parse cookie manually (no cookie-parser dependency)
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    const match = cookieHeader.match(/(?:^|;\s*)soulquad_token=([^;]*)/);
    if (match) token = decodeURIComponent(match[1]);
  }

  if (!token) {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    }
  }

  if (!token) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const payload = verifyToken(token);

  if (!payload) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }

  req.userId = payload.id;
  next();
}
