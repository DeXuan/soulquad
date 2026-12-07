import { Router } from 'express';
import crypto from 'crypto';
import { query, get, all } from '../db/database.js';
import { authMiddleware, verifyPassword, hashPassword, generateSalt, validatePassword } from '../auth/index.js';

export const settingsRoutes = Router();

// All routes require authentication
settingsRoutes.use(authMiddleware);

// Get user settings
settingsRoutes.get('/', async (req, res) => {
  try {
    const userId = req.userId;

    // Get or create settings
    let settings = await get(
      'SELECT * FROM user_settings WHERE user_id = $1',
      [userId]
    );

    if (!settings) {
      // Create default settings
      const defaultNotification = {
        match_notification: true,
        message_notification: true,
        like_notification: true,
        comment_notification: true,
        moment_like_notification: true,
        moment_comment_notification: true,
        daily_pick_notification: true,
        system_notification: true
      };

      const defaultPrivacy = {
        profile_visibility: 'all',
        moments_visibility: 'all',
        allow_stranger_message: true,
        show_online_status: true,
        show_last_active: true
      };

      await query(
        `INSERT INTO user_settings (user_id, notification_settings, privacy_settings)
         VALUES ($1, $2, $3)`,
        [userId, JSON.stringify(defaultNotification), JSON.stringify(defaultPrivacy)]
      );

      settings = {
        user_id: userId,
        notification_settings: defaultNotification,
        privacy_settings: defaultPrivacy
      };
    }

    // Parse JSON fields if they are strings
    const notification = typeof settings.notification_settings === 'string'
      ? JSON.parse(settings.notification_settings)
      : settings.notification_settings;

    const privacy = typeof settings.privacy_settings === 'string'
      ? JSON.parse(settings.privacy_settings)
      : settings.privacy_settings;

    res.json({
      notification,
      privacy
    });
  } catch (err) {
    console.error('Get settings error:', err);
    res.status(500).json({ error: 'Failed to get settings' });
  }
});

// Update notification settings
settingsRoutes.put('/notification', async (req, res) => {
  try {
    const userId = req.userId;
    const { notification } = req.body;

    if (!notification || typeof notification !== 'object') {
      return res.status(400).json({ error: 'Invalid notification settings' });
    }

    // Validate notification fields
    const validFields = [
      'match_notification', 'message_notification', 'like_notification',
      'comment_notification', 'moment_like_notification', 'moment_comment_notification',
      'daily_pick_notification', 'system_notification'
    ];

    const sanitized = {};
    for (const field of validFields) {
      if (field in notification) {
        sanitized[field] = Boolean(notification[field]);
      }
    }

    // Check if settings exist
    const existing = await get(
      'SELECT id FROM user_settings WHERE user_id = $1',
      [userId]
    );

    if (existing) {
      await query(
        `UPDATE user_settings
         SET notification_settings = notification_settings || $1,
             updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $2`,
        [JSON.stringify(sanitized), userId]
      );
    } else {
      await query(
        `INSERT INTO user_settings (user_id, notification_settings)
         VALUES ($1, $2)`,
        [userId, JSON.stringify(sanitized)]
      );
    }

    res.json({ success: true, message: '通知设置已保存' });
  } catch (err) {
    console.error('Update notification settings error:', err);
    res.status(500).json({ error: 'Failed to update notification settings' });
  }
});

// Update privacy settings
settingsRoutes.put('/privacy', async (req, res) => {
  try {
    const userId = req.userId;
    const { privacy } = req.body;

    if (!privacy || typeof privacy !== 'object') {
      return res.status(400).json({ error: 'Invalid privacy settings' });
    }

    // Validate privacy fields
    const sanitized = {};

    if ('profile_visibility' in privacy) {
      const validValues = ['all', 'matched', 'none'];
      sanitized.profile_visibility = validValues.includes(privacy.profile_visibility)
        ? privacy.profile_visibility : 'all';
    }

    if ('moments_visibility' in privacy) {
      const validValues = ['all', 'matched', 'none'];
      sanitized.moments_visibility = validValues.includes(privacy.moments_visibility)
        ? privacy.moments_visibility : 'all';
    }

    if ('allow_stranger_message' in privacy) {
      sanitized.allow_stranger_message = Boolean(privacy.allow_stranger_message);
    }

    if ('show_online_status' in privacy) {
      sanitized.show_online_status = Boolean(privacy.show_online_status);
    }

    if ('show_last_active' in privacy) {
      sanitized.show_last_active = Boolean(privacy.show_last_active);
    }

    // Check if settings exist
    const existing = await get(
      'SELECT id FROM user_settings WHERE user_id = $1',
      [userId]
    );

    if (existing) {
      await query(
        `UPDATE user_settings
         SET privacy_settings = privacy_settings || $1,
             updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $2`,
        [JSON.stringify(sanitized), userId]
      );
    } else {
      await query(
        `INSERT INTO user_settings (user_id, privacy_settings)
         VALUES ($1, $2)`,
        [userId, JSON.stringify(sanitized)]
      );
    }

    res.json({ success: true, message: '隐私设置已保存' });
  } catch (err) {
    console.error('Update privacy settings error:', err);
    res.status(500).json({ error: 'Failed to update privacy settings' });
  }
});

// Change password
settingsRoutes.put('/password', async (req, res) => {
  try {
    const userId = req.userId;
    const { old_password, new_password } = req.body;

    if (!old_password || !new_password) {
      return res.status(400).json({ error: '请填写旧密码和新密码' });
    }

    const pwCheck = validatePassword(new_password);
    if (!pwCheck.valid) {
      return res.status(400).json({ error: pwCheck.error });
    }

    // Get user
    const user = await get(
      'SELECT id, password_hash, password_salt FROM users WHERE id = $1',
      [userId]
    );

    if (!user) {
      return res.status(404).json({ error: '用户不存在' });
    }

    // Verify old password (timing-safe)
    const oldResult = verifyPassword(old_password, user.password_hash, user.password_salt);
    if (!oldResult.valid) {
      return res.status(400).json({ error: '旧密码不正确' });
    }

    // Generate new salt and hash
    const newSalt = generateSalt();
    const newHash = hashPassword(new_password, newSalt);

    // Update password
    await query(
      `UPDATE users
       SET password_hash = $1, password_salt = $2, updated_at = CURRENT_TIMESTAMP
       WHERE id = $3`,
      [newHash, newSalt, userId]
    );

    res.json({ success: true, message: '密码修改成功' });
  } catch (err) {
    console.error('Change password error:', err);
    res.status(500).json({ error: 'Failed to change password' });
  }
});

// Submit feedback
settingsRoutes.post('/feedback', async (req, res) => {
  try {
    const userId = req.userId;
    const { type, content, contact, images } = req.body;

    if (!content || content.trim().length === 0) {
      return res.status(400).json({ error: '请填写反馈内容' });
    }

    if (content.length > 2000) {
      return res.status(400).json({ error: '反馈内容不能超过2000字' });
    }

    const validTypes = ['bug', 'feature', 'improvement', 'other'];
    const feedbackType = validTypes.includes(type) ? type : 'other';

    const id = crypto.randomUUID();
    await query(
      `INSERT INTO feedbacks (id, user_id, type, content, contact, images_json)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        id,
        userId,
        feedbackType,
        content.trim(),
        contact || '',
        JSON.stringify(images || [])
      ]
    );

    res.json({ success: true, message: '感谢你的反馈！我们会认真处理' });
  } catch (err) {
    console.error('Submit feedback error:', err);
    res.status(500).json({ error: 'Failed to submit feedback' });
  }
});

// Delete account
settingsRoutes.delete('/account', async (req, res) => {
  try {
    const userId = req.userId;
    const { password } = req.body;

    if (!password) {
      return res.status(400).json({ error: '请输入密码以确认删除' });
    }

    // Get user
    const user = await get(
      'SELECT id, password_hash, password_salt FROM users WHERE id = $1',
      [userId]
    );

    if (!user) {
      return res.status(404).json({ error: '用户不存在' });
    }

    // Verify password (timing-safe — was previously using !== which is not timing-safe)
    const pwResult = verifyPassword(password, user.password_hash, user.password_salt);
    if (!pwResult.valid) {
      return res.status(400).json({ error: '密码不正确' });
    }

    // Delete user (cascade will handle related data)
    await query('DELETE FROM users WHERE id = $1', [userId]);

    res.json({ success: true, message: '账号已删除' });
  } catch (err) {
    console.error('Delete account error:', err);
    res.status(500).json({ error: 'Failed to delete account' });
  }
});