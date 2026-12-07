import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createServer } from 'http';
import { Server } from 'socket.io';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import dotenv from 'dotenv';
dotenv.config();

// Validate required environment variables
const requiredEnvVars = ['PG_PASSWORD', 'TOKEN_SECRET', 'PG_HOST'];
for (const envVar of requiredEnvVars) {
  if (!process.env[envVar]) {
    console.error(`FATAL: Missing required environment variable: ${envVar}`);
    process.exit(1);
  }
}

// Validate TOKEN_SECRET strength
if (process.env.TOKEN_SECRET.length < 32) {
  console.error('FATAL: TOKEN_SECRET must be at least 32 characters');
  process.exit(1);
}

// Warn about development secrets in production
if (process.env.NODE_ENV === 'production') {
  if (process.env.TOKEN_SECRET.includes('dev-only') || process.env.TOKEN_SECRET.includes('test')) {
    console.error('FATAL: TOKEN_SECRET appears to be a development secret');
    process.exit(1);
  }
  if (process.env.PG_PASSWORD.includes('2024') || process.env.PG_PASSWORD.includes('password')) {
    console.error('WARNING: PG_PASSWORD appears to be weak');
  }
}

import { initDb, query, get } from './db/database.js';
import { authRoutes } from './routes/auth.js';
import { userRoutes } from './routes/users.js';
import { matchRoutes } from './routes/matches.js';
import { messageRoutes } from './routes/messages.js';
import { aiRoutes } from './routes/ai.js';
import { notificationRoutes } from './routes/notifications.js';
import { createNotification } from './services/notification.js';
import { soulTestRoutes } from './routes/soulTest.js';
import { verifyToken } from './auth/index.js';
import { cityRoutes } from './routes/cities.js';
import { momentRoutes } from './routes/moments.js';
import { settingsRoutes } from './routes/settings.js';
import { wechatRoutes } from './routes/wechat.js';
import { pmRoutes } from './routes/pm.js';
import { adminRoutes } from './routes/admin.js';
import { requestMonitor, startStatsCollector } from './middleware/monitor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const httpServer = createServer(app);

// Security headers — CSP tightened for production (no unsafe-eval)
const isDev = process.env.NODE_ENV !== 'production';
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: isDev
        ? ["'self'", "'unsafe-inline'", "'unsafe-eval'"]
        : ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https:", "http:", "blob:"],
      fontSrc: ["'self'", "data:"],
      connectSrc: isDev
        ? ["'self'", "ws:", "wss:"]
        : ["'self'", "https:", "wss:"],
      mediaSrc: ["'self'", "blob:"],
      objectSrc: ["'none'"],
      frameSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      upgradeInsecureRequests: null
    }
  },
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: "cross-origin" },
  referrerPolicy: { policy: "strict-origin-when-cross-origin" },
  hsts: false
}));

// Secure CORS configuration - whitelist allowed origins
const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'http://localhost:5173,http://localhost:3000,capacitor://localhost,http://localhost').split(',');
const io = new Server(httpServer, {
  cors: {
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error('Not allowed by CORS'));
      }
    },
    methods: ['GET', 'POST'],
    credentials: true
  },
  pingTimeout: 60000,
  pingInterval: 25000,
  maxHttpBufferSize: 1e6, // 1MB
  allowEIO3: false // Disable legacy Engine.IO
});

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  exposedHeaders: ['X-Total-Count'],
  maxAge: 86400 // 24 hours
}));
app.use(express.json({ limit: '10mb' })); // Allow large avatar uploads

// Rate limiting
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { error: 'Too many auth attempts, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);

const messageLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: { error: 'Too many messages, slow down' },
});
app.use('/api/messages', messageLimiter);

const likeLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 60,
  message: { error: 'Too many requests, slow down' },
});
app.use('/api/matches/like', likeLimiter);
app.use('/api/matches/pass', likeLimiter);

// Global API rate limiter
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200, // limit each IP to 200 requests per windowMs
  message: { error: 'Too many requests from this IP, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api/', globalLimiter);

const aiLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: { error: 'AI request limit reached, try again later' },
});
app.use('/api/ai', aiLimiter);

// Security middleware to block suspicious requests
app.use((req, res, next) => {
  // Block common attack patterns
  const suspiciousPatterns = [
    /(\.\.\/)/,  // Directory traversal
    /(<script[^>]*>)/i,  // XSS
    /(union\s+select)/i,  // SQL injection
    /(drop\s+table)/i,  // SQL injection
    /(insert\s+into)/i,  // SQL injection
    /(delete\s+from)/i,  // SQL injection
    /(javascript:)/i,  // JavaScript protocol
    /(on[a-z]+\s*=)/i,  // Event handlers (onclick=, onload=) - excludes on_= like location_mode=
  ];

  const url = req.url;
  const body = JSON.stringify(req.body || {});

  for (const pattern of suspiciousPatterns) {
    if (pattern.test(url) || pattern.test(body)) {
      console.warn(`Blocked suspicious request from ${req.ip}: ${url}`);
      return res.status(400).json({ error: 'Invalid request' });
    }
  }

  // Block requests with suspicious headers
  const suspiciousHeaders = ['x-forwarded-for', 'x-real-ip', 'x-client-ip'];
  for (const header of suspiciousHeaders) {
    if (req.headers[header] && typeof req.headers[header] === 'string') {
      const value = req.headers[header];
      if (value.includes(',') || value.includes(';') || value.includes('||')) {
        console.warn(`Blocked request with suspicious header ${header}: ${value}`);
        return res.status(400).json({ error: 'Invalid request' });
      }
    }
  }

  next();
});

// Initialize database and start server
async function start() {
  await initDb();
  console.log('Database initialized');

  // Make io available to routes
  app.set('io', io);

  // Request logging middleware
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      const duration = Date.now() - start;
      if (duration > 1000) { // Log slow requests
        console.warn(`Slow request: ${req.method} ${req.url} - ${duration}ms`);
      }
    });

    // Add security headers to all responses
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    next();
  });

  // Request monitoring middleware
  app.use(requestMonitor);

  // Routes
  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/matches', matchRoutes);
  app.use('/api/messages', messageRoutes);
  app.use('/api/ai', aiRoutes);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api/soul-test', soulTestRoutes);
  app.use('/api/cities', cityRoutes);
  app.use('/api/moments', momentRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/auth', wechatRoutes);
  if (process.env.ENABLE_PM_MODULE === 'true') {
    app.use('/api/pm', pmRoutes);
  }
  app.use('/api/admin', adminRoutes);

  // Serve frontend static files in production under /web prefix
  const distPath = join(__dirname, '..', 'dist');
  app.use('/web', express.static(distPath, {
    maxAge: '1d', // Cache static files for 1 day
    etag: true,
    lastModified: true
  }));

  // Health check
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString(), uptime: process.uptime() });
  });

  // Root redirect to /web
  app.get('/', (req, res) => res.redirect('/web'));

  // SPA fallback - serve index.html for /web routes
  app.use((req, res) => {
    if (req.path.startsWith('/web')) {
      res.sendFile(join(distPath, 'index.html'));
    } else {
      res.status(404).json({ error: 'API endpoint not found' });
    }
  });

  // Global error handler
  app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);

    // Don't leak error details in production
    const isProduction = process.env.NODE_ENV === 'production';
    const errorMessage = isProduction ? 'Internal server error' : err.message;

    res.status(500).json({
      error: errorMessage,
      ...(isProduction ? {} : { stack: err.stack })
    });
  });

  // Graceful shutdown handling
  process.on('SIGTERM', () => {
    console.log('SIGTERM received. Shutting down gracefully...');
    httpServer.close(() => {
      console.log('Server closed');
      process.exit(0);
    });
  });

  process.on('SIGINT', () => {
    console.log('SIGINT received. Shutting down gracefully...');
    httpServer.close(() => {
      console.log('Server closed');
      process.exit(0);
    });
  });

  process.on('uncaughtException', (err) => {
    console.error('Uncaught Exception:', err);
    process.exit(1);
  });

  process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled Rejection at:', promise, 'reason:', reason);
    process.exit(1);
  });

  // Socket.io connection handling
  global.connectedUsers = new Map();

  io.use((socket, next) => {
    // Read token from httpOnly cookie (sent automatically by browser)
    let token = null;
    const cookieHeader = socket.handshake.headers.cookie;
    if (cookieHeader) {
      const match = cookieHeader.match(/(?:^|;\s*)soulquad_token=([^;]*)/);
      if (match) token = decodeURIComponent(match[1]);
    }
    // Fallback to auth field for backward compatibility
    if (!token) token = socket.handshake.auth.token;

    if (token) {
      const payload = verifyToken(token);
      if (payload && payload.exp && Date.now() < payload.exp) {
        socket.userId = payload.id;
        return next();
      }
    }
    next(new Error('Authentication error'));
  });

  io.on('connection', (socket) => {
    const token = socket.handshake.auth.token;
    if (token && socket.userId) {
      global.connectedUsers.set(socket.userId, socket.id);
    }

    socket.on('join_room', async (matchId) => {
      // Validate UUID format (36 chars with hyphens)
      if (!matchId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(matchId)) {
        return;
      }
      // Verify user is a participant in this match
      try {
        const match = await get(
          'SELECT id FROM matches WHERE id = $1 AND (oder_a_id = $2 OR oder_b_id = $2) AND mutual_liked = true',
          [matchId, socket.userId]
        );
        if (match) {
          socket.join(matchId);
        }
      } catch (err) {
        console.error('join_room error:', err);
      }
    });

    socket.on('send_message', async (data) => {
      if (!socket.userId) {
        return;
      }
      const { match_id, content, message_type } = data;

      if (!content || content.length > 5000) {
        return;
      }

      const allowedTypes = ['text', 'image', 'audio'];
      const safeType = allowedTypes.includes(message_type) ? message_type : 'text';

      try {
        // Verify user is a participant in this match
        const match = await get(
          'SELECT id FROM matches WHERE id = $1 AND (oder_a_id = $2 OR oder_b_id = $2) AND mutual_liked = true',
          [match_id, socket.userId]
        );
        if (!match) {
          socket.emit('error', { message: 'Not authorized for this conversation' });
          return;
        }

        const id = crypto.randomUUID();
        const now = new Date().toISOString();

        await query(`
          INSERT INTO messages (id, match_id, sender_id, content, message_type, created_at)
          VALUES ($1, $2, $3, $4, $5, $6)
        `, [id, match_id, socket.userId, content, safeType, now]);

        const message = {
          id,
          match_id,
          sender_id: socket.userId,
          content,
          message_type: safeType,
          created_at: now,
          read_at: null
        };

        io.to(match_id).emit('new_message', message);
      } catch (err) {
        console.error('send_message error:', err);
        socket.emit('error', { message: 'Failed to send message' });
      }
    });

    socket.on('disconnect', () => {
      if (socket.userId) {
        global.connectedUsers.delete(socket.userId);
      }
    });
  });

  const PORT = process.env.PORT || 3001;

  httpServer.listen(PORT, () => {
    console.log(`SoulQuad server running on http://localhost:${PORT}`);
    // Start system stats collector
    startStatsCollector(io);
  });
}

start().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});