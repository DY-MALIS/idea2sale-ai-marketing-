import { afterEach, describe, expect, it, vi } from 'vitest';
import { attributeSharedTelegramPost, contentPlanCaptionText, resolveTelegramDestination, sharedBotCanPublishToChannel } from '../../api/_telegramDestination.js';

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.TELEGRAM_SHARED_CHANNEL_ID;
  delete process.env.TELEGRAM_SHARED_BOT_OWNER_UID;
});

const admins = [
  { status: 'creator', user: { id: 123 } },
  { status: 'administrator', can_post_messages: true, user: { id: 456, username: 'dgacademy_official_bot' } },
];

const fakeDb = ({ account = {}, link = null, binding = null, owner = {} } = {}) => ({
  collection: (name) => ({
    doc: (id) => ({
      get: async () => ({ data: () => name === 'business_profiles'
        ? (id === 'customer' ? account : owner)
        : name === 'telegram_approval_links' ? link
        : binding }),
    }),
  }),
});

describe('content plan caption text', () => {
  it('uses the written headline and CTA for an image row instead of the bare planning topic', () => {
    expect(contentPlanCaptionText({
      type: 'image', topic: 'AI technology and the future of work',
      headline: 'AI is changing how Cambodia works', cta: 'Join the free workshop',
    })).toBe('AI is changing how Cambodia works\n\nJoin the free workshop');
  });

  it('falls back to the topic when an image row has no headline', () => {
    expect(contentPlanCaptionText({ type: 'image', topic: 'Weekly update' })).toBe('Weekly update');
  });

  it('uses the written voice-over script for a video row instead of the bare planning topic', () => {
    expect(contentPlanCaptionText({ type: 'video', topic: 'Product demo', voiceOverText: 'មើលមុខងារថ្មីរបស់យើងនៅថ្ងៃនេះ!' }))
      .toBe('មើលមុខងារថ្មីរបស់យើងនៅថ្ងៃនេះ!');
  });

  it('falls back to the topic when a video row has no voice-over script', () => {
    expect(contentPlanCaptionText({ type: 'video', topic: 'Behind the scenes' })).toBe('Behind the scenes');
  });
});

describe('shared Telegram publishing destination', () => {
  it('adds attribution to every shared-channel post even without an approval flag', async () => {
    process.env.TELEGRAM_SHARED_CHANNEL_ID = '-1004495121549';
    const db = fakeDb({ account: { businessName: 'Customer Business' } });
    expect(await attributeSharedTelegramPost(db, 'customer', '-1004495121549', 'New offer')).toBe(
      'Customer Business\nChat: https://t.me/dgacademy_official_bot?start=b_customer\n\nNew offer');
    expect(await attributeSharedTelegramPost(db, 'customer', '@aimarketingengine', 'New offer')).toContain('Customer Business\nChat:');
    expect(await attributeSharedTelegramPost(db, 'customer', '@my-own-channel', 'New offer')).toBe('New offer');
  });

  it('blocks a saved personal bot from posting to the shared channel without a business name', async () => {
    const db = fakeDb({ account: { telegramBotToken: 'own-token', telegramChannelUrl: '@aimarketingengine' } });
    await expect(attributeSharedTelegramPost(db, 'customer', '@aimarketingengine', 'New offer'))
      .rejects.toThrow('Save a business name');
  });
  it('publishes a Google-linked business to the configured shared channel without its own channel', async () => {
    process.env.TELEGRAM_SHARED_CHANNEL_ID = '-1004495121549';
    process.env.TELEGRAM_SHARED_BOT_OWNER_UID = 'bot-owner';
    const db = fakeDb({
      account: { businessName: 'Customer Business' },
      link: { botOwnerId: 'bot-owner', telegramUserId: '123', chatId: '123' },
      binding: { uid: 'customer', botOwnerId: 'bot-owner', chatId: '123' },
      owner: { telegramBotToken: 'shared-token', telegramBotActive: true, telegramBotUsername: 'dgacademy_official_bot' },
    });
    expect(await resolveTelegramDestination(db, 'customer')).toEqual({ token: 'shared-token', chatId: '-1004495121549' });
    expect(await resolveTelegramDestination(db, 'customer', false)).toEqual({ token: '', chatId: '' });
  });

  it('uses the shared channel ID when an older profile saved @aimarketingengine', async () => {
    process.env.TELEGRAM_SHARED_CHANNEL_ID = '-1004495121549';
    process.env.TELEGRAM_SHARED_BOT_OWNER_UID = 'bot-owner';
    const db = fakeDb({
      account: { businessName: 'Customer Business', telegramChannelUrl: '@aimarketingengine' },
      link: { botOwnerId: 'bot-owner', telegramUserId: '123', chatId: '123' },
      binding: { uid: 'customer', botOwnerId: 'bot-owner', chatId: '123' },
      owner: { telegramBotToken: 'shared-token', telegramBotActive: true, telegramBotUsername: 'dgacademy_official_bot' },
    });
    expect(await resolveTelegramDestination(db, 'customer')).toEqual({ token: 'shared-token', chatId: '-1004495121549' });
    expect(await resolveTelegramDestination(db, 'customer', false)).toEqual({ token: '', chatId: '' });
  });

  it('uses the saved Bot Token for @aimarketingengine when one is present', async () => {
    process.env.TELEGRAM_SHARED_CHANNEL_ID = '-1004495121549';
    process.env.TELEGRAM_SHARED_BOT_OWNER_UID = 'bot-owner';
    const db = fakeDb({
      account: { businessName: 'Customer Business', telegramBotToken: 'own-token', telegramBotActive: true, telegramBotUsername: 'customer_bot', telegramChannelUrl: '@aimarketingengine' },
      link: { botOwnerId: 'bot-owner', telegramUserId: '123', chatId: '123' },
      binding: { uid: 'customer', botOwnerId: 'bot-owner', chatId: '123' },
      owner: { telegramBotToken: 'shared-token', telegramBotActive: true, telegramBotUsername: 'dgacademy_official_bot' },
    });
    expect(await resolveTelegramDestination(db, 'customer')).toEqual({ token: 'own-token', chatId: '@aimarketingengine' });
    expect(await resolveTelegramDestination(db, 'customer', false)).toEqual({ token: 'own-token', chatId: '@aimarketingengine' });
  });

  it('lets the shared bot owner use the configured channel while approvals still require a private chat link', async () => {
    process.env.TELEGRAM_SHARED_CHANNEL_ID = '-1004495121549';
    process.env.TELEGRAM_SHARED_BOT_OWNER_UID = 'bot-owner';
    const db = fakeDb({ owner: { businessName: 'DGACADEMY', telegramBotToken: 'shared-token', telegramBotActive: true, telegramBotUsername: 'dgacademy_official_bot' } });
    expect(await resolveTelegramDestination(db, 'bot-owner')).toEqual({ token: 'shared-token', chatId: '-1004495121549' });
  });

  it('uses the saved Bot Token with a linked website account channel', async () => {
    process.env.TELEGRAM_SHARED_CHANNEL_ID = '-1004495121549';
    process.env.TELEGRAM_SHARED_BOT_OWNER_UID = 'bot-owner';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, result: admins }) }));
    const db = fakeDb({
      account: { telegramBotToken: 'own-token', telegramChannelUrl: '@customerchannel' },
      link: { botOwnerId: 'bot-owner', telegramUserId: '123', chatId: '123' },
      binding: { uid: 'customer', botOwnerId: 'bot-owner', chatId: '123' },
      owner: { telegramBotToken: 'shared-token', telegramBotActive: true, telegramBotUsername: 'dgacademy_official_bot' },
    });
    expect(await resolveTelegramDestination(db, 'customer')).toEqual({ token: 'own-token', chatId: '@customerchannel' });
  });

  it('publishes with an active personal bot while keeping a shared approval link', async () => {
    process.env.TELEGRAM_SHARED_CHANNEL_ID = '-1004495121549';
    process.env.TELEGRAM_SHARED_BOT_OWNER_UID = 'bot-owner';
    const db = fakeDb({
      account: { businessName: 'Customer Business', telegramBotToken: 'own-token', telegramBotActive: true, telegramBotUsername: 'customer_bot', telegramChannelUrl: '@malis_contents' },
      link: { botOwnerId: 'bot-owner', telegramUserId: '123', chatId: '123' },
      binding: { uid: 'customer', botOwnerId: 'bot-owner', chatId: '123' },
      owner: { telegramBotToken: 'shared-token', telegramBotActive: true, telegramBotUsername: 'dgacademy_official_bot' },
    });
    expect(await resolveTelegramDestination(db, 'customer')).toEqual({ token: 'own-token', chatId: '@malis_contents' });
    expect(await resolveTelegramDestination(db, 'customer', false)).toEqual({ token: 'own-token', chatId: '@malis_contents' });
  });

  it('requires the linked user and shared bot to be channel posting admins', () => {
    expect(sharedBotCanPublishToChannel(admins, '123')).toBe(true);
    expect(sharedBotCanPublishToChannel(admins, '999')).toBe(false);
    expect(sharedBotCanPublishToChannel([{ ...admins[0], status: 'member' }, admins[1]], '123')).toBe(false);
    expect(sharedBotCanPublishToChannel([admins[0], { ...admins[1], can_post_messages: false }], '123')).toBe(false);
  });

  it('rejects a stale or mismatched shared bot link', async () => {
    const db = fakeDb({
      account: { telegramChannelUrl: '@customerchannel' },
      link: { botOwnerId: 'bot-owner', telegramUserId: '123', chatId: '123' },
      binding: { uid: 'someone-else', botOwnerId: 'bot-owner', chatId: '123' },
      owner: { telegramBotToken: 'shared-token', telegramBotActive: true, telegramBotUsername: 'dgacademy_official_bot' },
    });
    expect(await resolveTelegramDestination(db, 'customer')).toEqual({ token: '', chatId: '' });
  });

  it('uses an activated personal bot when an old shared link no longer works', async () => {
    const db = fakeDb({
      account: { telegramBotToken: 'owner-token', telegramBotActive: true, telegramBotUsername: 'customer_bot', telegramChannelUrl: '@aimarketingengine' },
      link: { botOwnerId: 'bot-owner', telegramUserId: '123', chatId: '123' },
      binding: { uid: 'someone-else', botOwnerId: 'bot-owner', chatId: '123' },
      owner: { telegramBotToken: 'shared-token', telegramBotActive: true, telegramBotUsername: 'dgacademy_official_bot' },
    });
    expect(await resolveTelegramDestination(db, 'customer')).toEqual({ token: 'owner-token', chatId: '@aimarketingengine' });
  });

  it('refuses a channel where the linked user is not an administrator', async () => {
    process.env.TELEGRAM_SHARED_CHANNEL_ID = '-1004495121549';
    process.env.TELEGRAM_SHARED_BOT_OWNER_UID = 'bot-owner';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, result: admins.slice(1) }) }));
    const db = fakeDb({
      account: { telegramChannelUrl: '@otherchannel' },
      link: { botOwnerId: 'bot-owner', telegramUserId: '123', chatId: '123' },
      binding: { uid: 'customer', botOwnerId: 'bot-owner', chatId: '123' },
      owner: { telegramBotToken: 'shared-token', telegramBotActive: true, telegramBotUsername: 'dgacademy_official_bot' },
    });
    expect(await resolveTelegramDestination(db, 'customer')).toEqual({ token: '', chatId: '' });
  });

  it('keeps an unlinked owner bot destination unchanged', async () => {
    const db = fakeDb({ account: { telegramBotToken: 'owner-token', telegramChannelUrl: '@ownerchannel' } });
    expect(await resolveTelegramDestination(db, 'customer')).toEqual({ token: 'owner-token', chatId: '@ownerchannel' });
  });

  it('prefers the bot owner’s saved channel over the shared fallback', async () => {
    process.env.TELEGRAM_SHARED_CHANNEL_ID = '-1004495121549';
    process.env.TELEGRAM_SHARED_BOT_OWNER_UID = 'bot-owner';
    const db = fakeDb({ owner: { businessName: 'DGACADEMY', telegramBotToken: 'shared-token', telegramBotActive: true, telegramBotUsername: 'dgacademy_official_bot', telegramChannelUrl: '@ownchannel' } });
    expect(await resolveTelegramDestination(db, 'bot-owner')).toEqual({ token: 'shared-token', chatId: '@ownchannel' });
  });
});
