import { Router } from 'express';
import crypto from 'crypto';
import { query } from '../db/database.js';
import { generateToken, generateSalt, hashPassword, setAuthCookie } from '../auth/index.js';

export const wechatRoutes = Router();

// 微信小程序登录
// 需要在 .env 中配置:
// WECHAT_APPID=your_appid
// WECHAT_SECRET=your_secret
wechatRoutes.post('/wechat-login', async (req, res) => {
  try {
    const { code } = req.body;

    if (!code) {
      return res.status(400).json({ error: 'Missing code', message: '缺少微信登录code' });
    }

    const appId = process.env.WECHAT_APPID;
    const secret = process.env.WECHAT_SECRET;

    if (!appId || !secret) {
      return res.status(500).json({ error: 'Config error', message: '微信登录未配置，请在 .env 中设置 WECHAT_APPID 和 WECHAT_SECRET' });
    }

    // 调用微信 jscode2session 接口
    const wxUrl = `https://api.weixin.qq.com/sns/jscode2session?appid=${appId}&secret=${secret}&js_code=${code}&grant_type=authorization_code`;

    const wxResponse = await fetch(wxUrl);
    const wxData = await wxResponse.json();

    if (wxData.errcode) {
      console.error('WeChat login error:', wxData);
      return res.status(400).json({ error: 'WeChat error', message: '微信登录失败: ' + wxData.errmsg });
    }

    const { openid } = wxData;

    if (!openid) {
      return res.status(400).json({ error: 'No openid', message: '获取openid失败' });
    }

    // 查找已有用户
    const existingUsers = await query(
      'SELECT * FROM users WHERE openid = $1',
      [openid]
    );

    let user;
    let isNewUser = false;

    if (existingUsers.rows.length === 0) {
      // 新用户 - 创建账号
      isNewUser = true;
      const nickname = '微信用户' + crypto.randomBytes(3).toString('hex');
      const username = 'wx_' + crypto.randomBytes(6).toString('hex');
      const salt = generateSalt();
      const randomPassword = crypto.randomBytes(16).toString('hex');
      const passwordHash = hashPassword(randomPassword, salt);

      const avatarUrl = `https://api.dicebear.com/7.x/micah/png?seed=${username}&size=800&backgroundColor=b6e3f4,c0aede,d1d4f9,ffd5dc,ffdfbf`;

      const insertResult = await query(
        `INSERT INTO users (username, password_hash, password_salt, nickname, avatar_url, openid, profile_completed)
         VALUES ($1, $2, $3, $4, $5, $6, false)
         RETURNING *`,
        [username, passwordHash, salt, nickname, avatarUrl, openid]
      );

      user = insertResult.rows[0];
    } else {
      user = existingUsers.rows[0];
    }

    // 生成 token（微信小程序 30 天有效期）
    const token = generateToken(user, 30);

    // 返回用户信息（排除敏感字段）
    const { password_hash, password_salt, ...safeUser } = user;

    setAuthCookie(res, token, 30);
    res.json({
      user: safeUser,
      isNewUser
    });

  } catch (err) {
    console.error('WeChat login error:', err);
    res.status(500).json({ error: 'Server error', message: '服务器错误' });
  }
});
