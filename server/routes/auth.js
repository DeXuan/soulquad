import { Router } from 'express';
import crypto from 'crypto';
import { query, get } from '../db/database.js';
import {
  generateToken, verifyToken, authMiddleware,
  generateSalt, hashPassword, hashWithLegacySalt, verifyPassword,
  validatePassword, setAuthCookie, clearAuthCookie
} from '../auth/index.js';

// Parse user agent to extract device info
function parseUserAgent(ua) {
  if (!ua) return { device_type: 'unknown', browser: 'unknown', os: 'unknown', device_name: 'unknown' };

  let device_type = 'desktop';
  let browser = 'unknown';
  let os = 'unknown';
  let device_name = 'unknown';

  // Device type
  if (/mobile|android|iphone|ipad|ipod/i.test(ua)) {
    device_type = /ipad|tablet/i.test(ua) ? 'tablet' : 'mobile';
  }

  // Browser
  if (/chrome/i.test(ua)) browser = 'Chrome';
  else if (/firefox/i.test(ua)) browser = 'Firefox';
  else if (/safari/i.test(ua)) browser = 'Safari';
  else if (/edge/i.test(ua)) browser = 'Edge';
  else if (/opera|opr/i.test(ua)) browser = 'Opera';
  else if (/msie|trident/i.test(ua)) browser = 'IE';

  // OS
  if (/windows/i.test(ua)) os = 'Windows';
  else if (/macintosh|mac os/i.test(ua)) os = 'macOS';
  else if (/linux/i.test(ua)) os = 'Linux';
  else if (/android/i.test(ua)) os = 'Android';
  else if (/iphone|ipad|ipod/i.test(ua)) os = 'iOS';

  // Device name
  if (device_type === 'mobile') {
    if (/iphone/i.test(ua)) device_name = 'iPhone';
    else if (/android/i.test(ua)) device_name = 'Android Phone';
    else device_name = 'Mobile Device';
  } else if (device_type === 'tablet') {
    if (/ipad/i.test(ua)) device_name = 'iPad';
    else device_name = 'Tablet';
  } else {
    device_name = `${os} PC`;
  }

  return { device_type, browser, os, device_name };
}

// Log login history
async function logLoginHistory(userId, req, status = 'success', failReason = '') {
  try {
    const ip = req.ip || req.connection?.remoteAddress || '';
    const ua = req.headers['user-agent'] || '';
    const { device_type, browser, os, device_name } = parseUserAgent(ua);

    // Create device ID from UA + IP
    const deviceId = crypto.createHash('md5').update(`${ua}-${ip}`).digest('hex').substring(0, 16);

    await query(
      `INSERT INTO login_history (user_id, ip_address, user_agent, device_type, device_name, browser, os, status, fail_reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [userId, ip, ua, device_type, device_name, browser, os, status, failReason]
    );

    // Update or create device record
    await query(
      `INSERT INTO user_devices (user_id, device_id, device_name, device_type, browser, os, ip_address, last_active, is_current)
       VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP, true)
       ON CONFLICT (user_id, device_id)
       DO UPDATE SET last_active = CURRENT_TIMESTAMP, ip_address = $6, is_current = true`,
      [userId, deviceId, device_name, device_type, browser, os, ip]
    );

    // Reset other devices as not current
    await query(
      `UPDATE user_devices SET is_current = false WHERE user_id = $1 AND device_id != $2`,
      [userId, deviceId]
    );
  } catch (err) {
    console.error('Failed to log login history:', err.message);
  }
}

export const authRoutes = Router();
// Re-export from shared auth module for backward compatibility
export { verifyToken, authMiddleware } from '../auth/index.js';

authRoutes.post('/register', async (req, res) => {
  const { username, password, nickname } = req.body;

  if (!username || !password || !nickname) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  if (username.length < 3 || username.length > 30) {
    return res.status(400).json({ error: 'Username must be 3-30 characters' });
  }

  const pwCheck = validatePassword(password);
  if (!pwCheck.valid) {
    return res.status(400).json({ error: pwCheck.error });
  }

  if (nickname.length < 1 || nickname.length > 50) {
    return res.status(400).json({ error: 'Nickname must be 1-50 characters' });
  }

  try {
    const existing = await get('SELECT id FROM users WHERE username = $1', [username]);
    if (existing) {
      return res.status(400).json({ error: 'Registration failed' });
    }

    const id = crypto.randomUUID();
    const salt = generateSalt();
    const passwordHash = hashPassword(password, salt);
    const token = generateToken({ id, username });

    await query(
      'INSERT INTO users (id, username, password_hash, nickname, password_salt, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [id, username, passwordHash, nickname, salt, new Date().toISOString()]
    );

    const user = await get('SELECT id, username, nickname, age, gender, avatar_url, bio, mbti, soul_quadrant, soul_score, user_tier, is_verified, profile_completed, ai_description, city, height, education, occupation, annual_income, has_house, has_car, purpose, mode, created_at FROM users WHERE id = $1', [id]);
    delete user.password_hash;
    delete user.password_salt;

    // Log registration as first login
    await logLoginHistory(id, req);

    setAuthCookie(res, token);
    res.json({ user });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Registration failed' });
  }
});

authRoutes.post('/login', async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: 'Missing credentials' });
  }

  try {
    const user = await get('SELECT * FROM users WHERE username = $1', [username]);

    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const pwResult = verifyPassword(password, user.password_hash, user.password_salt);
    if (pwResult.needsUpgrade) {
      const newSalt = generateSalt();
      const newHash = hashPassword(password, newSalt);
      await query('UPDATE users SET password_hash = $1, password_salt = $2 WHERE id = $3', [newHash, newSalt, user.id]);
    }

    if (!pwResult.valid) {
      // Log failed login attempt
      await logLoginHistory(user.id, req, 'failed', '密码错误');
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Check if user is banned
    if (user.is_banned) {
      await logLoginHistory(user.id, req, 'banned', user.ban_reason || '账号已被封禁');
      return res.status(403).json({ error: '账号已被封禁', reason: user.ban_reason });
    }

    const token = generateToken(user);
    delete user.password_hash;
    delete user.password_salt;
    delete user.avatar_data; // Reduce response size; frontend uses avatar_url fallback

    // Update last_active
    await query('UPDATE users SET last_active = CURRENT_TIMESTAMP WHERE id = $1', [user.id]);

    // Log successful login
    await logLoginHistory(user.id, req);

    setAuthCookie(res, token);
    res.json({ user });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

authRoutes.get('/me', authMiddleware, async (req, res) => {
  try {
    const user = await get('SELECT id, username, nickname, age, gender, avatar_url, bio, mbti, soul_quadrant, soul_score, user_tier, is_verified, profile_completed, ai_description, city, height, education, occupation, annual_income, has_house, has_car, purpose, mode, created_at FROM users WHERE id = $1', [req.userId]);

    if (!user) {
      return res.status(401).json({ error: 'User not found' });
    }

    delete user.password_hash;
    delete user.password_salt;
    res.json(user);
  } catch (err) {
    console.error('Me error:', err);
    res.status(500).json({ error: 'Failed to get user' });
  }
});

authRoutes.post('/logout', async (req, res) => {
  clearAuthCookie(res);
  res.json({ success: true, message: 'Logged out' });
});