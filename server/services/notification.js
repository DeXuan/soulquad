import crypto from 'crypto';
import { query } from '../db/database.js';

/**
 * Create a notification for a user.
 * Centralized service — all callers use this instead of raw SQL.
 */
export async function createNotification(userId, type, title, content, data = {}) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  await query(`
    INSERT INTO notifications (id, user_id, type, title, content, data, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
  `, [id, userId, type, title, content, JSON.stringify(data), now]);

  return id;
}
