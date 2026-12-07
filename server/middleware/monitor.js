import { query } from '../db/database.js';

// Request monitoring middleware
export function requestMonitor(req, res, next) {
  const startTime = Date.now();

  // Capture original end
  const originalEnd = res.end;

  res.end = function (...args) {
    const responseTime = Date.now() - startTime;

    // Log to database (async, don't block response)
    logRequest(req, res, responseTime).catch(err => {
      console.error('Failed to log request:', err.message);
    });

    // Call original end
    originalEnd.apply(this, args);
  };

  next();
}

async function logRequest(req, res, responseTime) {
  // Skip health checks and static files
  if (req.path === '/api/health' || !req.path.startsWith('/api')) {
    return;
  }

  const userId = req.userId || null;
  const ip = req.ip || req.connection?.remoteAddress || '';

  try {
    await query(
      `INSERT INTO api_logs (method, path, status_code, response_time_ms, user_id, ip_address, user_agent, error_message)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        req.method,
        req.path,
        res.statusCode,
        responseTime,
        userId,
        ip,
        req.headers['user-agent'] || '',
        res.statusCode >= 400 ? (res.statusMessage || '') : ''
      ]
    );
  } catch (err) {
    // Silently fail - don't break the app for logging issues
  }
}

// System stats collector (runs periodically)
let statsInterval = null;

export function startStatsCollector(io) {
  if (statsInterval) return;

  statsInterval = setInterval(async () => {
    try {
      const stats = await collectSystemStats();
      await saveSystemStats(stats);

      // Broadcast to connected admin clients
      if (io) {
        io.to('admin-monitor').emit('system-stats', stats);
      }
    } catch (err) {
      console.error('Stats collection error:', err.message);
    }
  }, 60000); // Every minute

  // Initial collection
  collectSystemStats().then(stats => saveSystemStats(stats)).catch(() => {});
}

export function stopStatsCollector() {
  if (statsInterval) {
    clearInterval(statsInterval);
    statsInterval = null;
  }
}

async function collectSystemStats() {
  const os = await import('os');

  // CPU usage
  const cpus = os.cpus();
  const cpuUsage = cpus.reduce((acc, cpu) => {
    const total = Object.values(cpu.times).reduce((a, b) => a + b, 0);
    const idle = cpu.times.idle;
    return acc + ((total - idle) / total) * 100;
  }, 0) / cpus.length;

  // Memory usage
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const memoryUsage = (usedMem / totalMem) * 100;

  // Online users from Socket.IO
  const onlineUsers = global.connectedUsers ? global.connectedUsers.size : 0;

  // Recent API stats
  let totalRequests = 0;
  let errorCount = 0;
  let avgResponseTime = 0;

  try {
    const statsResult = await query(
      `SELECT
        COUNT(*) as total,
        COUNT(*) FILTER (WHERE status_code >= 400) as errors,
        COALESCE(AVG(response_time_ms), 0) as avg_time
       FROM api_logs
       WHERE created_at > NOW() - INTERVAL '5 minutes'`
    );

    if (statsResult.rows[0]) {
      totalRequests = parseInt(statsResult.rows[0].total) || 0;
      errorCount = parseInt(statsResult.rows[0].errors) || 0;
      avgResponseTime = Math.round(parseFloat(statsResult.rows[0].avg_time) || 0);
    }
  } catch (err) {
    // Ignore DB errors for stats
  }

  return {
    cpu_usage: Math.round(cpuUsage * 100) / 100,
    memory_usage: Math.round(memoryUsage * 100) / 100,
    memory_total_mb: Math.round(totalMem / 1024 / 1024),
    memory_used_mb: Math.round(usedMem / 1024 / 1024),
    active_connections: global.connectedUsers ? global.connectedUsers.size : 0,
    online_users: onlineUsers,
    total_requests: totalRequests,
    error_count: errorCount,
    avg_response_time_ms: avgResponseTime,
    uptime_seconds: Math.floor(process.uptime()),
    node_version: process.version,
    platform: os.platform(),
    hostname: os.hostname()
  };
}

async function saveSystemStats(stats) {
  try {
    await query(
      `INSERT INTO system_stats (cpu_usage, memory_usage, memory_total_mb, memory_used_mb,
        active_connections, online_users, total_requests, error_count, avg_response_time_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        stats.cpu_usage,
        stats.memory_usage,
        stats.memory_total_mb,
        stats.memory_used_mb,
        stats.active_connections,
        stats.online_users,
        stats.total_requests,
        stats.error_count,
        stats.avg_response_time_ms
      ]
    );
  } catch (err) {
    // Silently fail
  }
}

// Alert checker
export async function checkSystemAlerts() {
  try {
    const stats = await collectSystemStats();

    // High CPU alert
    if (stats.cpu_usage > 90) {
      await createAlert('high_cpu', 'warning', 'CPU 使用率过高',
        `当前 CPU 使用率: ${stats.cpu_usage}%`, { cpu_usage: stats.cpu_usage });
    }

    // High memory alert
    if (stats.memory_usage > 90) {
      await createAlert('high_memory', 'warning', '内存使用率过高',
        `当前内存使用率: ${stats.memory_usage}%`, { memory_usage: stats.memory_usage });
    }

    // High error rate alert
    if (stats.total_requests > 10 && (stats.error_count / stats.total_requests) > 0.1) {
      await createAlert('high_error_rate', 'warning', 'API 错误率过高',
        `最近5分钟错误率: ${Math.round((stats.error_count / stats.total_requests) * 100)}%`,
        { error_rate: stats.error_count / stats.total_requests });
    }

    // Slow response alert
    if (stats.avg_response_time_ms > 5000) {
      await createAlert('slow_response', 'info', 'API 响应缓慢',
        `平均响应时间: ${stats.avg_response_time_ms}ms`, { avg_time: stats.avg_response_time_ms });
    }
  } catch (err) {
    // Silently fail
  }
}

async function createAlert(type, severity, title, message, metadata = {}) {
  try {
    // Check if similar unresolved alert exists
    const existing = await query(
      `SELECT id FROM system_alerts
       WHERE alert_type = $1 AND is_resolved = false
       AND created_at > NOW() - INTERVAL '1 hour'`,
      [type]
    );

    if (existing.rows.length === 0) {
      await query(
        `INSERT INTO system_alerts (alert_type, severity, title, message, metadata)
         VALUES ($1, $2, $3, $4, $5)`,
        [type, severity, title, message, JSON.stringify(metadata)]
      );
    }
  } catch (err) {
    // Silently fail
  }
}
