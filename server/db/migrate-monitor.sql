-- System Monitor Tables

-- Login history table
CREATE TABLE IF NOT EXISTS login_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  login_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  ip_address VARCHAR(50) DEFAULT '',
  user_agent TEXT DEFAULT '',
  device_type VARCHAR(20) DEFAULT 'unknown',
  device_name VARCHAR(100) DEFAULT '',
  browser VARCHAR(50) DEFAULT '',
  os VARCHAR(50) DEFAULT '',
  location VARCHAR(100) DEFAULT '',
  status VARCHAR(20) DEFAULT 'success',
  fail_reason VARCHAR(200) DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_login_history_user ON login_history(user_id);
CREATE INDEX IF NOT EXISTS idx_login_history_time ON login_history(login_at DESC);

-- User devices table (for device management)
CREATE TABLE IF NOT EXISTS user_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id VARCHAR(100) NOT NULL,
  device_name VARCHAR(100) DEFAULT '',
  device_type VARCHAR(20) DEFAULT 'unknown',
  browser VARCHAR(50) DEFAULT '',
  os VARCHAR(50) DEFAULT '',
  ip_address VARCHAR(50) DEFAULT '',
  last_active TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  is_current BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id, device_id)
);

CREATE INDEX IF NOT EXISTS idx_user_devices_user ON user_devices(user_id);

-- API request logs (for monitoring)
CREATE TABLE IF NOT EXISTS api_logs (
  id BIGSERIAL PRIMARY KEY,
  method VARCHAR(10) NOT NULL,
  path VARCHAR(500) NOT NULL,
  status_code INTEGER DEFAULT 0,
  response_time_ms INTEGER DEFAULT 0,
  user_id UUID,
  ip_address VARCHAR(50) DEFAULT '',
  user_agent TEXT DEFAULT '',
  error_message TEXT DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_api_logs_time ON api_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_logs_path ON api_logs(path);
CREATE INDEX IF NOT EXISTS idx_api_logs_status ON api_logs(status_code);

-- System alerts table
CREATE TABLE IF NOT EXISTS system_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_type VARCHAR(50) NOT NULL,
  severity VARCHAR(20) DEFAULT 'info',
  title VARCHAR(200) NOT NULL,
  message TEXT DEFAULT '',
  metadata JSONB DEFAULT '{}',
  is_resolved BOOLEAN DEFAULT false,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_alerts_type ON system_alerts(alert_type);
CREATE INDEX IF NOT EXISTS idx_alerts_severity ON system_alerts(severity);
CREATE INDEX IF NOT EXISTS idx_alerts_resolved ON system_alerts(is_resolved);

-- System stats snapshot (hourly)
CREATE TABLE IF NOT EXISTS system_stats (
  id BIGSERIAL PRIMARY KEY,
  cpu_usage DECIMAL(5,2) DEFAULT 0,
  memory_usage DECIMAL(5,2) DEFAULT 0,
  memory_total_mb INTEGER DEFAULT 0,
  memory_used_mb INTEGER DEFAULT 0,
  disk_usage DECIMAL(5,2) DEFAULT 0,
  disk_total_gb INTEGER DEFAULT 0,
  disk_used_gb INTEGER DEFAULT 0,
  active_connections INTEGER DEFAULT 0,
  online_users INTEGER DEFAULT 0,
  total_requests INTEGER DEFAULT 0,
  error_count INTEGER DEFAULT 0,
  avg_response_time_ms INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_system_stats_time ON system_stats(created_at DESC);
