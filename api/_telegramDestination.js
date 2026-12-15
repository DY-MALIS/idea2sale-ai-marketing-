import { channelUsernameFromProfile, telegramDestinationFromProfile } from '../shared/telegramDestination.js';

const SHARED_CHANNEL_USERNAME = '@aimarketingengine';

export const isSharedTelegramChannel = (chatId) => {
  const destination = String(chatId || '').trim().toLowerCase();
  const sharedId = String(process.env.TELEGRAM_SHARED_CHANNEL_ID || '').trim().toLowerCase();
  return Boolean(destination && ((sharedId && destination === sharedId) || destination === SHARED_CHANNEL_USERNAME));
};

// The content plan only ever asks the model to write engaging copy into
// "headline"/"cta" (image rows) or "voiceOverText" (video rows) -- see
// contentPlanItemFieldRules in api/ai.js. "topic" is just the short internal
// planning label ("AI technology and the future of work"), never meant to be
// read by an audience. Auto-publish used to send that bare topic straight to
// Telegram as the caption; this picks the row's actual written copy instead,
// falling back to the topic only when a row has none.
export const contentPlanCaptionText = (item = {}) => {
  const topic = String(item?.topic || '').trim();
  if (item?.type === 'image') {
    const headline = String(item?.headline || '').trim();
    const cta = String(item?.cta || '').trim();
    return [headline || topic, cta].filter(Boolean).join('\n\n');
  }
  const voiceOverText = String(item?.voiceOverText || '').trim();
  return voiceOverText || topic;
};

export async function attributeSharedTelegramPost(db, userId, chatId, content = '') {
  const text = String(content || '').trim();
  if (!isSharedTelegramChannel(chatId)) return text;
  if (!db || !userId) throw new Error('Save a business name before publishing to the shared Telegram channel.');
  const profile = (await db.collection('business_profiles').doc(userId).get()).data() || {};
  const businessName = String(profile.businessName || '').trim();
  if (!businessName) throw new Error('Save a business name before publishing to the shared Telegram channel.');
  return `${businessName}\nChat: https://t.me/dgacademy_official_bot?start=b_${userId}${text ? `\n\n${text}` : ''}`;
}

export const sharedBotCanPublishToChannel = (administrators, telegramUserId) => {
  if (!Array.isArray(administrators)) return false;
  const member = administrators.find((admin) => String(admin.user?.id) === String(telegramUserId));
  const bot = administrators.find((admin) => String(admin.user?.username || '').toLowerCase() === 'dgacademy_official_bot');
  const mayPost = (admin) => admin?.status === 'creator' || (admin?.status === 'administrator' && admin.can_post_messages === true);
  return mayPost(member) && mayPost(bot);
};

// A linked account uses its own saved channel when the shared bot can post
// there. The configured shared channel also handles profiles that explicitly
// saved its username. The reciprocal chat binding prevents token borrowing.
export async function resolveTelegramDestination(db, userId, allowShared = true) {
  if (!db || !userId) return { token: '', chatId: '' };
  const [profileSnap, linkSnap] = await Promise.all([
    db.collection('business_profiles').doc(userId).get(),
    db.collection('telegram_approval_links').doc(userId).get(),
  ]);
  const profile = profileSnap.data() || {};
  const link = linkSnap.data();
  const sharedChannelId = String(process.env.TELEGRAM_SHARED_CHANNEL_ID || '').trim();
  const sharedOwnerId = String(process.env.TELEGRAM_SHARED_BOT_OWNER_UID || '').trim();
  const savedChannel = String(profile.telegramChannelUrl || profile.telegramChatId || '').trim();
  const usesSharedChannel = !savedChannel
    || channelUsernameFromProfile(savedChannel).toLowerCase() === SHARED_CHANNEL_USERNAME
    || savedChannel === sharedChannelId;
  const own = telegramDestinationFromProfile(profile);
  // The original publishing flow uses the Bot Token and channel saved in this
  // account's Business Profile. Chatbot activation is only needed for replies.
  if (own.token && own.chatId) return own;
  if (!link?.botOwnerId) {
    return allowShared && usesSharedChannel
      && sharedChannelId && userId === sharedOwnerId && profile.telegramBotActive === true
      && String(profile.telegramBotUsername || '').toLowerCase() === 'dgacademy_official_bot'
      && String(profile.businessName || '').trim()
      ? { token: String(profile.telegramBotToken || '').trim(), chatId: sharedChannelId }
      : { token: '', chatId: '' };
  }

  if (!link.telegramUserId || !link.chatId) return { token: '', chatId: '' };
  const [bindingSnap, botProfileSnap] = await Promise.all([
    db.collection('telegram_approval_chats').doc(`${link.botOwnerId}_${link.telegramUserId}`).get(),
    db.collection('business_profiles').doc(link.botOwnerId).get(),
  ]);
  const binding = bindingSnap.data();
  const botProfile = botProfileSnap.data() || {};
  if (binding?.uid !== userId || binding.botOwnerId !== link.botOwnerId
    || String(binding.chatId) !== String(link.chatId)
    || botProfile.telegramBotActive !== true
    || String(botProfile.telegramBotUsername || '').toLowerCase() !== 'dgacademy_official_bot') {
    return { token: '', chatId: '' };
  }
  if (!String(botProfile.telegramBotToken || '').trim()) return { token: '', chatId: '' };
  // A saved @aimarketingengine is the same destination as the configured
  // shared channel ID. Treat it like an empty channel field so older profiles
  // do not need a personal admin grant for the shared channel.
  if (allowShared && usesSharedChannel && sharedChannelId && link.botOwnerId === sharedOwnerId
    && String(profile.businessName || '').trim()) {
    return { token: String(botProfile.telegramBotToken || '').trim(), chatId: sharedChannelId };
  }
  if (usesSharedChannel) return { token: '', chatId: '' };
  const destination = telegramDestinationFromProfile({ ...profile, telegramBotToken: botProfile.telegramBotToken });
  if (!destination.chatId) {
    return { token: '', chatId: '' };
  }
  try {
    const response = await fetch(`https://api.telegram.org/bot${destination.token}/getChatAdministrators`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: destination.chatId, return_bots: true }),
      signal: AbortSignal.timeout(7000),
    });
    const result = await response.json();
    if (response.ok && result.ok && sharedBotCanPublishToChannel(result.result, link.telegramUserId)) return destination;
  } catch (error) {
    console.error('Could not verify shared bot channel access:', error?.message || error);
  }
  return { token: '', chatId: '' };
}
