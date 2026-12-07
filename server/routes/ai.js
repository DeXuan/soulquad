import { Router } from 'express';
import Anthropic from '@anthropic-ai/sdk';
import { query, get } from '../db/database.js';
import { authMiddleware } from '../auth/index.js';
import { MBTI_TYPES, QUADRANT_INFO } from './mbti-data.js';

export const aiRoutes = Router();

aiRoutes.use(authMiddleware);

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY || ''
});

aiRoutes.post('/soul-description', async (req, res) => {
  const userId = req.userId;
  if (!userId) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const user = await get('SELECT * FROM users WHERE id = $1', [userId]);

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (!user.mbti || !user.soul_quadrant) {
      return res.status(400).json({ error: 'Please complete soul test first' });
    }

    const mbtiInfo = MBTI_TYPES[user.mbti] || { name: '未知', description: '' };
    const quadrantInfo = QUADRANT_INFO[user.soul_quadrant] || { name: '未知', emoji: '' };
    const values = typeof user.values_json === 'string' ? JSON.parse(user.values_json || '[]') : (user.values_json || []);
    const interests = typeof user.interests_json === 'string' ? JSON.parse(user.interests_json || '[]') : (user.interests_json || []);

    if (!process.env.ANTHROPIC_API_KEY) {
      const mockDescription = generateMockDescription(user, mbtiInfo, quadrantInfo, values, interests);
      await query('UPDATE users SET ai_description = $1 WHERE id = $2', [mockDescription.description, userId]);
      return res.json(mockDescription);
    }

    try {
      const prompt = `你是一个专业的性格分析师。请为以下用户生成一份个性化的灵魂描述：

用户信息：
- MBTI性格类型：${user.mbti} (${mbtiInfo.name})
- 性格描述：${mbtiInfo.description}
- 灵魂象限：${quadrantInfo.emoji} ${quadrantInfo.name}
- 价值观：${values.join('、') || '未设置'}
- 兴趣爱好：${interests.join('、') || '未设置'}
- 性别：${user.gender === 'male' ? '男' : user.gender === 'female' ? '女' : '其他'}
- 年龄：${user.age || '未设置'}

请生成一份温暖、有深度的灵魂解读，包含：
1. 灵魂特质（50字左右）
2. 理想伴侣特征（60字左右）
3. 相处建议（50字左右）

请用中文回复，格式如下：
{"traits": "...", "idealPartner": "...", "advice": "..."}`;

      const message = await anthropic.messages.create({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 500,
        messages: [{
          role: 'user',
          content: prompt
        }]
      });

      const responseText = message.content[0].type === 'text' ? message.content[0].text : '';

      let result;
      try {
        result = JSON.parse(responseText);
      } catch {
        result = {
          traits: responseText.slice(0, 50),
          idealPartner: responseText.slice(50, 110),
          advice: responseText.slice(110, 160)
        };
      }

      const fullDescription = `【灵魂特质】${result.traits}\n\n【理想伴侣】${result.idealPartner}\n\n【相处建议】${result.advice}`;

      const aiData = JSON.stringify({
        description: fullDescription,
        traits: result.traits,
        idealPartner: result.idealPartner,
        advice: result.advice
      });

      await query('UPDATE users SET ai_description = $1 WHERE id = $2', [aiData, userId]);

      res.json(JSON.parse(aiData));
    } catch (error) {
      console.error('AI API error:', error);
      const mockDescription = generateMockDescription(user, mbtiInfo, quadrantInfo, values, interests);
      await query('UPDATE users SET ai_description = $1 WHERE id = $2', [JSON.stringify(mockDescription), userId]);
      res.json(mockDescription);
    }
  } catch (err) {
    console.error('Soul description error:', err);
    res.status(500).json({ error: 'Failed to generate description' });
  }
});

// AI Chat Assistant - provides dating/relationship advice
aiRoutes.post('/chat-assistant', async (req, res) => {
  const userId = req.userId;
  if (!userId) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const { message, matchId } = req.body;
  if (!message || !message.trim()) {
    return res.status(400).json({ error: 'Message is required' });
  }

  try {
    const user = await get('SELECT * FROM users WHERE id = $1', [userId]);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Get match and other user info if matchId provided
    let otherUser = null;
    let matchInfo = null;
    if (matchId) {
      matchInfo = await get(`
        SELECT * FROM matches WHERE id = $1 AND (oder_a_id = $2 OR oder_b_id = $2)
      `, [matchId, userId]);

      if (matchInfo) {
        const otherUserId = matchInfo.oder_a_id === userId ? matchInfo.oder_b_id : matchInfo.oder_a_id;
        otherUser = await get('SELECT * FROM users WHERE id = $1', [otherUserId]);
      }
    }

    // Get recent messages for context
    let recentMessages = [];
    if (matchId) {
      const { all } = await import('../db/database.js');
      recentMessages = await all(`
        SELECT content, sender_id, message_type, created_at
        FROM messages WHERE match_id = $1
        ORDER BY created_at DESC LIMIT 10
      `, [matchId]);
      recentMessages.reverse();
    }

    const mbtiInfo = MBTI_TYPES[user.mbti] || { name: '未知', description: '' };
    const quadrantInfo = QUADRANT_INFO[user.soul_quadrant] || { name: '未知', emoji: '' };

    // Build context for AI
    let context = `你是SoulQuad的灵魂助手，一个专业的婚恋交友顾问。你的任务是帮助用户在SoulQuad平台上找到合适的伴侣，提供恋爱建议和聊天技巧。

当前用户信息：
- 昵称：${user.nickname}
- 年龄：${user.age || '未知'}
- 性别：${user.gender === 'male' ? '男' : user.gender === 'female' ? '女' : '其他'}
- MBTI：${user.mbti || '未测试'} (${mbtiInfo.name})
- 灵魂象限：${quadrantInfo.emoji} ${quadrantInfo.name}
- 城市：${user.city || '未设置'}
- 职业：${user.occupation || '未设置'}`;

    if (otherUser) {
      const otherMbti = MBTI_TYPES[otherUser.mbti] || { name: '未知', description: '' };
      const otherQuadrant = QUADRANT_INFO[otherUser.soul_quadrant] || { name: '未知', emoji: '' };

      context += `

当前聊天对象信息：
- 昵称：${otherUser.nickname}
- 年龄：${otherUser.age || '未知'}
- 性别：${otherUser.gender === 'male' ? '男' : otherUser.gender === 'female' ? '女' : '其他'}
- MBTI：${otherUser.mbti || '未知'} (${otherMbti.name})
- 灵魂象限：${otherQuadrant.emoji} ${otherQuadrant.name}
- 灵魂匹配度：${matchInfo?.soulmate_index || 0}分`;

      if (recentMessages.length > 0) {
        context += `

最近聊天记录：
${recentMessages.map(m => `${m.sender_id === userId ? '我' : '对方'}：${m.message_type === 'text' ? m.content : '[非文字消息]'}`).join('\n')}`;
      }
    }

    context += `

请用温暖、专业的方式回答用户的问题。回答要简洁（150字以内），有建设性，符合中国人的社交习惯。不要使用markdown格式。`;

    // Mock response when no API key
    if (!process.env.ANTHROPIC_API_KEY) {
      const mockResponse = generateMockChatResponse(message, otherUser);
      return res.json({ reply: mockResponse });
    }

    try {
      const aiMessage = await anthropic.messages.create({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 300,
        system: context,
        messages: [{
          role: 'user',
          content: message
        }]
      });

      const reply = aiMessage.content[0].type === 'text' ? aiMessage.content[0].text : '抱歉，我暂时无法回答这个问题。';
      res.json({ reply });
    } catch (aiError) {
      console.error('AI API error:', aiError);
      const mockResponse = generateMockChatResponse(message, otherUser);
      res.json({ reply: mockResponse });
    }
  } catch (err) {
    console.error('Chat assistant error:', err);
    res.status(500).json({ error: 'Failed to get response' });
  }
});

function generateMockChatResponse(message, otherUser) {
  const lowerMsg = message.toLowerCase();

  if (lowerMsg.includes('开场白') || lowerMsg.includes('怎么打招呼') || lowerMsg.includes('第一句话')) {
    return otherUser
      ? `可以试试从${otherUser.nickname}的资料入手，比如聊聊共同兴趣。真诚、自然的开场白最打动人，比如："你好呀，看到你也喜欢XX，最近有发现什么好玩的吗？"不要用太套路的话术哦。`
      : '真诚是最好的开场白！可以从对方的资料或兴趣入手，展现你的好奇心。比如聊聊共同爱好，或者对某件事的看法。避免千篇一律的"在吗"，让对方感受到你的用心。';
  }

  if (lowerMsg.includes('约') || lowerMsg.includes('见面') || lowerMsg.includes('线下')) {
    return '建议先在线上聊几天，感觉合适再约见面。第一次见面选公共场所，比如咖啡厅或商场，时间控制在1-2小时。不要给太大压力，轻松自然地相处就好。记得告诉朋友你的去向哦！';
  }

  if (lowerMsg.includes('聊什么') || lowerMsg.includes('话题') || lowerMsg.includes('不知道说什么')) {
    const tips = otherUser
      ? `可以和${otherUser.nickname}聊聊：1. 共同兴趣爱好 2. 最近看的电影/书/综艺 3. 美食推荐 4. 旅行经历 5. 生活中的趣事。`
      : '好的聊天话题：1. 共同兴趣爱好 2. 最近看的电影/书/综艺 3. 美食推荐 4. 旅行经历 5. 生活趣事 6. 未来规划。';
    return tips + '记住多倾听，少评判，让对话自然流动。';
  }

  if (lowerMsg.includes('冷场') || lowerMsg.includes('尬聊') || lowerMsg.includes('没话说')) {
    return '冷场很正常，不用紧张！可以：1. 分享一张有趣的照片 2. 问一个开放性问题 3. 聊聊当下的环境或天气 4. 回忆之前聊过的话题。如果实在聊不下去，也别强求，给彼此一些空间，下次再聊。';
  }

  if (lowerMsg.includes('表白') || lowerMsg.includes('在一起') || lowerMsg.includes('关系')) {
    return '建议在充分了解对方后再考虑表白。观察对方对你的态度：是否主动找你聊天、愿意花时间陪你、对你的话题感兴趣。表白要真诚直接，不要给对方太大压力，接受任何结果。';
  }

  if (lowerMsg.includes('吵架') || lowerMsg.includes('矛盾') || lowerMsg.includes('生气')) {
    return '处理矛盾的建议：1. 先冷静下来，不要在情绪激动时做决定 2. 用"我感觉"代替"你总是"来表达 3. 倾听对方的想法 4. 找到问题根源而非纠结表面 5. 一起寻找解决方案。记住，吵架是沟通的一种方式，关键是如何解决。';
  }

  return '作为你的恋爱小助手，我建议你：保持真诚、尊重对方、多倾听少评判。每个人都是独特的，没有万能的恋爱公式。如果你有具体问题，随时可以问我哦！';
}

function generateMockDescription(user, mbtiInfo, quadrantInfo, values, interests) {
  const descriptions = {
    explorer: {
      traits: '你是一个天生的探险家，热爱自由，喜欢尝试新事物。你的生活充满了色彩和惊喜。',
      idealPartner: '寻找一个能够理解你对自由的渴望、愿意陪你一起探索世界的伴侣。',
      advice: '给彼此足够的空间，一起规划旅行和冒险，会让关系更加亲密。'
    },
    builder: {
      traits: '你踏实稳重，注重实际，善于规划和组织。你是值得信赖的依靠。',
      idealPartner: '欣赏你的稳定性，能够理解你对秩序的需求的人。',
      advice: '学会欣赏过程中的小惊喜，不要只专注于结果。'
    },
    artist: {
      traits: '你情感丰富，追求美和独特的表达方式。你有着独特的审美和创造力。',
      idealPartner: '能够欣赏你的艺术气质，理解你内心深处情感的人。',
      advice: '找到一个能够与你产生情感共鸣的伴侣很重要。'
    },
    philosopher: {
      traits: '你善于思考，追求深度和真理。你对生活有独特的洞察力。',
      idealPartner: '能够与你进行深度对话，支持你思考的人。',
      advice: '有时候行动比思考更重要，试着活在当下。'
    }
  };

  const desc = descriptions[user.soul_quadrant] || descriptions.philosopher;

  return {
    description: `【灵魂特质】${desc.traits}\n\n【理想伴侣】${desc.idealPartner}\n\n【相处建议】${desc.advice}`,
    traits: desc.traits,
    idealPartner: desc.idealPartner,
    advice: desc.advice
  };
}