import { Router } from 'express';
import crypto from 'crypto';
import os from 'os';
import { query, get, all } from '../db/database.js';
import { authMiddleware } from '../auth/index.js';
import { checkSystemAlerts } from '../middleware/monitor.js';
import { createNotification } from '../services/notification.js';

export const adminRoutes = Router();

// Admin middleware - check if user is admin
const adminMiddleware = async (req, res, next) => {
  try {
    const user = await get('SELECT role FROM users WHERE id = $1', [req.userId]);
    if (!user || user.role !== 'admin') {
      return res.status(403).json({ error: '需要管理员权限' });
    }
    next();
  } catch (err) {
    res.status(500).json({ error: '权限验证失败' });
  }
};

adminRoutes.use(authMiddleware);
adminRoutes.use(adminMiddleware);

// ========== System Monitor APIs ==========

// Get real-time system stats
adminRoutes.get('/stats/realtime', async (req, res) => {
  try {
    const cpus = os.cpus();
    const cpuUsage = cpus.reduce((acc, cpu) => {
      const total = Object.values(cpu.times).reduce((a, b) => a + b, 0);
      const idle = cpu.times.idle;
      return acc + ((total - idle) / total) * 100;
    }, 0) / cpus.length;

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;

    // Database connection pool stats
    let dbStats = { total: 0, idle: 0, active: 0 };
    try {
      const poolResult = await query(
        'SELECT count(*) as total, count(*) FILTER (WHERE state = \'idle\') as idle, count(*) FILTER (WHERE state = \'active\') as active FROM pg_stat_activity WHERE datname = current_database()'
      );
      if (poolResult.rows[0]) {
        dbStats = poolResult.rows[0];
      }
    } catch (err) {
      // Ignore
    }

    // Recent API stats
    const apiStats = await query(
      `SELECT
        COUNT(*) as total_requests,
        COUNT(*) FILTER (WHERE status_code >= 400) as error_count,
        COUNT(*) FILTER (WHERE status_code >= 500) as server_errors,
        COALESCE(AVG(response_time_ms), 0) as avg_response_time,
        COALESCE(MAX(response_time_ms), 0) as max_response_time,
        COUNT(*) FILTER (WHERE response_time_ms > 3000) as slow_requests
       FROM api_logs
       WHERE created_at > NOW() - INTERVAL '5 minutes'`
    );

    // Top slow endpoints
    const slowEndpoints = await query(
      `SELECT path, method, AVG(response_time_ms) as avg_time, COUNT(*) as count
       FROM api_logs
       WHERE created_at > NOW() - INTERVAL '1 hour'
       GROUP BY path, method
       ORDER BY avg_time DESC
       LIMIT 10`
    );

    // Error endpoints
    const errorEndpoints = await query(
      `SELECT path, method, status_code, COUNT(*) as count
       FROM api_logs
       WHERE created_at > NOW() - INTERVAL '1 hour' AND status_code >= 400
       GROUP BY path, method, status_code
       ORDER BY count DESC
       LIMIT 10`
    );

    res.json({
      server: {
        cpu_usage: Math.round(cpuUsage * 100) / 100,
        cpu_cores: cpus.length,
        memory_usage: Math.round((usedMem / totalMem) * 100 * 100) / 100,
        memory_total_mb: Math.round(totalMem / 1024 / 1024),
        memory_used_mb: Math.round(usedMem / 1024 / 1024),
        memory_free_mb: Math.round(freeMem / 1024 / 1024),
        uptime_seconds: Math.floor(process.uptime()),
        node_version: process.version,
        platform: os.platform(),
        hostname: os.hostname()
      },
      database: {
        connections: parseInt(dbStats.total) || 0,
        idle_connections: parseInt(dbStats.idle) || 0,
        active_connections: parseInt(dbStats.active) || 0
      },
      api: {
        total_requests: parseInt(apiStats.rows[0]?.total_requests) || 0,
        error_count: parseInt(apiStats.rows[0]?.error_count) || 0,
        server_errors: parseInt(apiStats.rows[0]?.server_errors) || 0,
        avg_response_time: Math.round(parseFloat(apiStats.rows[0]?.avg_response_time) || 0),
        max_response_time: parseInt(apiStats.rows[0]?.max_response_time) || 0,
        slow_requests: parseInt(apiStats.rows[0]?.slow_requests) || 0
      },
      online_users: global.connectedUsers ? global.connectedUsers.size : 0,
      slow_endpoints: slowEndpoints.rows,
      error_endpoints: errorEndpoints.rows
    });
  } catch (err) {
    console.error('Get realtime stats error:', err);
    res.status(500).json({ error: '获取实时统计失败' });
  }
});

// Get historical stats
adminRoutes.get('/stats/history', async (req, res) => {
  try {
    const hours = Math.min(parseInt(req.query.hours) || 24, 168); // Max 7 days
    const limit = Math.min(hours * 60, 1440); // Max 1 day of minute data

    const stats = await query(
      `SELECT
        cpu_usage, memory_usage, memory_total_mb, memory_used_mb,
        active_connections, online_users, total_requests, error_count,
        avg_response_time_ms, created_at
       FROM system_stats
       WHERE created_at > NOW() - INTERVAL '1 hour' * $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [hours, limit]
    );

    res.json(stats.rows);
  } catch (err) {
    console.error('Get history stats error:', err);
    res.status(500).json({ error: '获取历史统计失败' });
  }
});

// Get API request logs
adminRoutes.get('/api-logs', async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = Math.min(parseInt(req.query.limit) || 50, 200);
    const offset = (page - 1) * limit;
    const status = req.query.status;
    const method = req.query.method;
    const path = req.query.path;

    let where = 'WHERE created_at > NOW() - INTERVAL \'24 hours\'';
    const params = [];

    if (status) {
      if (status === 'error') {
        where += ' AND status_code >= 400';
      } else if (status === 'success') {
        where += ' AND status_code < 400';
      }
    }

    if (method) {
      params.push(method);
      where += ` AND method = $${params.length}`;
    }

    if (path) {
      params.push(`%${path}%`);
      where += ` AND path LIKE $${params.length}`;
    }

    params.push(limit, offset);

    const logs = await query(
      `SELECT id, method, path, status_code, response_time_ms, user_id, ip_address, error_message, created_at
       FROM api_logs
       ${where}
       ORDER BY created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    const countResult = await query(
      `SELECT COUNT(*) as total FROM api_logs ${where}`,
      params.slice(0, -2)
    );

    res.json({
      logs: logs.rows,
      total: parseInt(countResult.rows[0]?.total) || 0,
      page,
      limit
    });
  } catch (err) {
    console.error('Get API logs error:', err);
    res.status(500).json({ error: '获取API日志失败' });
  }
});

// ========== System Alerts APIs ==========

// Get alerts
adminRoutes.get('/alerts', async (req, res) => {
  try {
    const resolved = req.query.resolved === 'true';
    const limit = Math.min(parseInt(req.query.limit) || 50, 200);

    const alerts = await query(
      `SELECT * FROM system_alerts
       WHERE is_resolved = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [resolved, limit]
    );

    res.json(alerts.rows);
  } catch (err) {
    console.error('Get alerts error:', err);
    res.status(500).json({ error: '获取告警失败' });
  }
});

// Resolve alert
adminRoutes.put('/alerts/:id/resolve', async (req, res) => {
  try {
    await query(
      `UPDATE system_alerts SET is_resolved = true, resolved_at = CURRENT_TIMESTAMP WHERE id = $1`,
      [req.params.id]
    );
    res.json({ success: true, message: '告警已解决' });
  } catch (err) {
    console.error('Resolve alert error:', err);
    res.status(500).json({ error: '解决告警失败' });
  }
});

// Trigger alert check
adminRoutes.post('/alerts/check', async (req, res) => {
  try {
    await checkSystemAlerts();
    res.json({ success: true, message: '告警检查完成' });
  } catch (err) {
    console.error('Check alerts error:', err);
    res.status(500).json({ error: '告警检查失败' });
  }
});

// ========== User Management APIs ==========

// Get all users (admin)
adminRoutes.get('/users', async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = Math.min(parseInt(req.query.limit) || 20, 100);
    const offset = (page - 1) * limit;
    const search = req.query.search;
    const tier = req.query.tier;
    const gender = req.query.gender;
    const status = req.query.status;

    let where = 'WHERE 1=1';
    const params = [];

    if (search) {
      params.push(`%${search}%`);
      where += ` AND (nickname ILIKE $${params.length} OR username ILIKE $${params.length} OR id::text ILIKE $${params.length})`;
    }

    if (tier) {
      params.push(tier);
      where += ` AND user_tier = $${params.length}`;
    }

    if (gender) {
      params.push(gender);
      where += ` AND gender = $${params.length}`;
    }

    if (status === 'active') {
      where += ' AND last_active > NOW() - INTERVAL \'7 days\'';
    } else if (status === 'inactive') {
      where += ' AND (last_active IS NULL OR last_active < NOW() - INTERVAL \'30 days\')';
    }

    params.push(limit, offset);

    const users = await query(
      `SELECT id, username, nickname, age, gender, avatar_url, mbti, soul_quadrant, soul_score,
              user_tier, is_verified, profile_completed, city, education, occupation,
              match_count, activity_score, last_active, created_at
       FROM users
       ${where}
       ORDER BY created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    const countResult = await query(
      `SELECT COUNT(*) as total FROM users ${where}`,
      params.slice(0, -2)
    );

    res.json({
      users: users.rows,
      total: parseInt(countResult.rows[0]?.total) || 0,
      page,
      limit
    });
  } catch (err) {
    console.error('Get users error:', err);
    res.status(500).json({ error: '获取用户列表失败' });
  }
});

// Get user detail (admin)
adminRoutes.get('/users/:id', async (req, res) => {
  try {
    const user = await get(
      `SELECT u.*,
        (SELECT COUNT(*) FROM matches WHERE (oder_a_id = u.id OR oder_b_id = u.id) AND mutual_liked = true) as total_matches,
        (SELECT COUNT(*) FROM messages m JOIN matches mt ON m.match_id = mt.id WHERE mt.oder_a_id = u.id OR mt.oder_b_id = u.id) as total_messages,
        (SELECT COUNT(*) FROM moments WHERE user_id = u.id) as total_moments,
        (SELECT COUNT(*) FROM notifications WHERE user_id = u.id) as total_notifications
       FROM users u WHERE u.id = $1`,
      [req.params.id]
    );

    if (!user) {
      return res.status(404).json({ error: '用户不存在' });
    }

    // Get login history
    const loginHistory = await query(
      `SELECT * FROM login_history WHERE user_id = $1 ORDER BY login_at DESC LIMIT 20`,
      [req.params.id]
    );

    // Get devices
    const devices = await query(
      `SELECT * FROM user_devices WHERE user_id = $1 ORDER BY last_active DESC`,
      [req.params.id]
    );

    // Remove sensitive data
    const { password_hash, password_salt, ...safeUser } = user;

    res.json({
      user: safeUser,
      login_history: loginHistory.rows,
      devices: devices.rows
    });
  } catch (err) {
    console.error('Get user detail error:', err);
    res.status(500).json({ error: '获取用户详情失败' });
  }
});

// Update user (admin)
adminRoutes.put('/users/:id', async (req, res) => {
  try {
    const { nickname, gender, age, city, user_tier, is_verified, soul_score, bio } = req.body;
    const updates = [];
    const values = [];
    let paramIndex = 1;

    if (nickname !== undefined) { updates.push(`nickname = $${paramIndex++}`); values.push(nickname); }
    if (gender !== undefined) { updates.push(`gender = $${paramIndex++}`); values.push(gender); }
    if (age !== undefined) { updates.push(`age = $${paramIndex++}`); values.push(age); }
    if (city !== undefined) { updates.push(`city = $${paramIndex++}`); values.push(city); }
    if (user_tier !== undefined) { updates.push(`user_tier = $${paramIndex++}`); values.push(user_tier); }
    if (is_verified !== undefined) { updates.push(`is_verified = $${paramIndex++}`); values.push(is_verified); }
    if (soul_score !== undefined) { updates.push(`soul_score = $${paramIndex++}`); values.push(soul_score); }
    if (bio !== undefined) { updates.push(`bio = $${paramIndex++}`); values.push(bio); }

    if (updates.length === 0) {
      return res.status(400).json({ error: '没有要更新的字段' });
    }

    updates.push(`updated_at = $${paramIndex++}`);
    values.push(new Date().toISOString());
    values.push(req.params.id);

    await query(`UPDATE users SET ${updates.join(', ')} WHERE id = $${paramIndex}`, values);

    res.json({ success: true, message: '用户信息已更新' });
  } catch (err) {
    console.error('Update user error:', err);
    res.status(500).json({ error: '更新用户失败' });
  }
});

// Ban user
adminRoutes.post('/users/:id/ban', async (req, res) => {
  try {
    const { reason, duration_hours } = req.body;
    const userId = req.params.id;

    // Check if user exists
    const user = await get('SELECT id, nickname FROM users WHERE id = $1', [userId]);
    if (!user) {
      return res.status(404).json({ error: '用户不存在' });
    }

    // Create ban record
    const banId = crypto.randomUUID();
    const expiresAt = duration_hours
      ? new Date(Date.now() + duration_hours * 3600000).toISOString()
      : null;

    await query(
      `INSERT INTO user_bans (id, user_id, reason, expires_at, banned_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [banId, userId, reason || '', expiresAt, req.userId]
    );

    // Update user status
    await query(
      `UPDATE users SET is_banned = true, ban_reason = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
      [reason || '', userId]
    );

    // Create notification for user
    const banContent = `您的账号已被封禁。原因：${reason || '违反社区规范'}${expiresAt ? `\n解封时间：${new Date(expiresAt).toLocaleString()}` : '\n永久封禁'}`;
    await createNotification(userId, 'system', '账号被封禁', banContent, { ban_id: banId });

    res.json({ success: true, message: '用户已被封禁' });
  } catch (err) {
    console.error('Ban user error:', err);
    res.status(500).json({ error: '封禁用户失败' });
  }
});

// Unban user
adminRoutes.post('/users/:id/unban', async (req, res) => {
  try {
    const userId = req.params.id;

    await query(
      `UPDATE users SET is_banned = false, ban_reason = '', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
      [userId]
    );

    // Mark ban as expired
    await query(
      `UPDATE user_bans SET expires_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND expires_at IS NULL`,
      [userId]
    );

    // Notify user
    await createNotification(userId, 'system', '账号已解封', '您的账号已解封，可以正常使用。');

    res.json({ success: true, message: '用户已解封' });
  } catch (err) {
    console.error('Unban user error:', err);
    res.status(500).json({ error: '解封用户失败' });
  }
});

// ========== Dashboard Stats ==========

adminRoutes.get('/dashboard', async (req, res) => {
  try {
    // User stats
    const userStats = await query(
      `SELECT
        COUNT(*) as total_users,
        COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours') as new_today,
        COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days') as new_week,
        COUNT(*) FILTER (WHERE last_active > NOW() - INTERVAL '24 hours') as active_today,
        COUNT(*) FILTER (WHERE last_active > NOW() - INTERVAL '7 days') as active_week,
        COUNT(*) FILTER (WHERE gender = 'male') as male_count,
        COUNT(*) FILTER (WHERE gender = 'female') as female_count
       FROM users`
    );

    // Match stats
    const matchStats = await query(
      `SELECT
        COUNT(*) as total_matches,
        COUNT(*) FILTER (WHERE mutual_liked = true) as mutual_matches,
        COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours') as new_today,
        COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days') as new_week
       FROM matches`
    );

    // Message stats
    const messageStats = await query(
      `SELECT
        COUNT(*) as total_messages,
        COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours') as today,
        COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days') as this_week
       FROM messages`
    );

    // Moment stats
    const momentStats = await query(
      `SELECT
        COUNT(*) as total_moments,
        COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours') as today,
        COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days') as this_week
       FROM moments`
    );

    // Tier distribution
    const tierDistribution = await query(
      `SELECT user_tier, COUNT(*) as count FROM users GROUP BY user_tier`
    );

    // City distribution (top 10)
    const cityDistribution = await query(
      `SELECT city, COUNT(*) as count FROM users WHERE city != '' GROUP BY city ORDER BY count DESC LIMIT 10`
    );

    // Age distribution
    const ageDistribution = await query(
      `SELECT
        CASE
          WHEN age < 20 THEN 'under_20'
          WHEN age BETWEEN 20 AND 24 THEN '20_24'
          WHEN age BETWEEN 25 AND 29 THEN '25_29'
          WHEN age BETWEEN 30 AND 34 THEN '30_34'
          WHEN age BETWEEN 35 AND 39 THEN '35_39'
          ELSE '40_plus'
        END as age_group,
        COUNT(*) as count
       FROM users WHERE age > 0
       GROUP BY age_group
       ORDER BY age_group`
    );

    // MBTI distribution (top 5)
    const mbtiDistribution = await query(
      `SELECT mbti, COUNT(*) as count FROM users WHERE mbti IS NOT NULL GROUP BY mbti ORDER BY count DESC LIMIT 5`
    );

    res.json({
      users: userStats.rows[0],
      matches: matchStats.rows[0],
      messages: messageStats.rows[0],
      moments: momentStats.rows[0],
      tier_distribution: tierDistribution.rows,
      city_distribution: cityDistribution.rows,
      age_distribution: ageDistribution.rows,
      mbti_distribution: mbtiDistribution.rows
    });
  } catch (err) {
    console.error('Get dashboard error:', err);
    res.status(500).json({ error: '获取仪表盘数据失败' });
  }
});

// ========== User Login History ==========

// Get user's own login history
adminRoutes.get('/login-history', async (req, res) => {
  try {
    const userId = req.userId;
    const limit = Math.min(parseInt(req.query.limit) || 20, 100);

    const history = await query(
      `SELECT * FROM login_history WHERE user_id = $1 ORDER BY login_at DESC LIMIT $2`,
      [userId, limit]
    );

    res.json(history.rows);
  } catch (err) {
    console.error('Get login history error:', err);
    res.status(500).json({ error: '获取登录历史失败' });
  }
});

// Get user's devices
adminRoutes.get('/devices', async (req, res) => {
  try {
    const userId = req.userId;

    const devices = await query(
      `SELECT * FROM user_devices WHERE user_id = $1 ORDER BY last_active DESC`,
      [userId]
    );

    res.json(devices.rows);
  } catch (err) {
    console.error('Get devices error:', err);
    res.status(500).json({ error: '获取设备列表失败' });
  }
});

// Remove device
adminRoutes.delete('/devices/:deviceId', async (req, res) => {
  try {
    const userId = req.userId;
    const deviceId = req.params.deviceId;

    await query(
      `DELETE FROM user_devices WHERE user_id = $1 AND id = $2`,
      [userId, deviceId]
    );

    res.json({ success: true, message: '设备已移除' });
  } catch (err) {
    console.error('Remove device error:', err);
    res.status(500).json({ error: '移除设备失败' });
  }
});
