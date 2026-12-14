import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  pages: vi.fn(), facebookQueue: vi.fn(), youtubeQueue: vi.fn(), tiktokQueue: vi.fn(), telegramQueue: vi.fn(),
}));
vi.mock('../../api/_facebook.js', () => ({ getFacebookPages: mock.pages, scheduleFacebookQStashDelivery: mock.facebookQueue }));
vi.mock('../../api/_youtube.js', () => ({ scheduleYouTubeQStashDelivery: mock.youtubeQueue }));
vi.mock('../../api/_tiktok.js', () => ({ scheduleTikTokQStashDelivery: mock.tiktokQueue }));
vi.mock('../../api/telegram/run-scheduled.js', () => ({ scheduleQStashDelivery: mock.telegramQueue }));
const { queueContentPlanDestinations } = await import('../../api/_contentPlanFanout.js');

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const fakeDb = (item, profile = {}, link = null, botProfile = {}) => {
  const posts = new Map();
  const itemRef = {
    kind: 'item', get: async () => ({ exists: true, data: () => item }),
    update: async (patch) => Object.assign(item, patch),
  };
  const db = {
    collection: (name) => name === 'content_plan_items'
      ? { doc: () => itemRef }
      : name === 'business_profiles' ? { doc: (id) => ({ get: async () => ({ data: () => id === item.userId ? profile : botProfile }) }) }
      : name === 'telegram_approval_links' ? { doc: () => ({ get: async () => ({ data: () => link }) }) }
      : name === 'telegram_approval_chats' ? { doc: () => ({ get: async () => ({ data: () => link ? { uid: item.userId, botOwnerId: link.botOwnerId, chatId: link.chatId } : null }) }) }
      : { doc: (id) => ({ id }) },
    runTransaction: async (callback) => callback({
      get: async (ref) => ref.kind === 'item'
        ? { exists: true, data: () => item }
        : { exists: posts.has(ref.id), data: () => posts.get(ref.id) },
      create: (ref, data) => posts.set(ref.id, data),
      update: (ref, patch) => Object.assign(posts.get(ref.id), patch),
    }),
  };
  return { db, posts, item };
};

describe('Content Plan publishing', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, result: [
      { status: 'creator', user: { id: 123 } },
      { status: 'administrator', can_post_messages: true, user: { id: 456, username: 'dgacademy_official_bot' } },
    ] }) }));
    mock.pages.mockReset().mockResolvedValue({ selectedPageId: '123' });
    mock.facebookQueue.mockReset().mockResolvedValue(true);
    mock.youtubeQueue.mockReset().mockResolvedValue(true);
    mock.tiktokQueue.mockReset().mockResolvedValue(true);
    mock.telegramQueue.mockReset().mockResolvedValue(true);
  });

  it('queues an image for Telegram and Facebook without approval', async () => {
    const { db, posts } = fakeDb({ userId: 'owner', type: 'image', status: 'PROCESSING', autoPublishDestinations: true, topic: 'Photo' });
    const result = await queueContentPlanDestinations(db, 'image-1', 'https://example.com/photo.jpg', {});
    expect(result.queued).toEqual(['TELEGRAM', 'FACEBOOK']);
    expect(posts.get('plan-image-1-telegram')).toMatchObject({ platform: 'TELEGRAM', mediaType: 'photo', publishMode: 'TELEGRAM_AUTO_POST' });
    expect(posts.get('plan-image-1-facebook')).toMatchObject({ platform: 'FACEBOOK', mediaType: 'photo', publishMode: 'FACEBOOK_PHOTO_AUTO_POST' });
    expect(posts.get('plan-image-1-telegram')).not.toHaveProperty('approvalRequired');
    expect(mock.youtubeQueue).not.toHaveBeenCalled();
    expect(mock.tiktokQueue).not.toHaveBeenCalled();
  });

  it('queues an image to TikTok too once the owner has consented', async () => {
    const { db, posts } = fakeDb({
      userId: 'owner', type: 'image', status: 'PROCESSING', autoPublishDestinations: true, topic: 'Poster',
      tiktokDirectPostConsent: true, tiktokCommercialDisclosure: true, tiktokOwnBrand: true,
    });
    const result = await queueContentPlanDestinations(db, 'image-tiktok-1', 'https://example.com/poster.jpg', {});
    expect(result.queued).toEqual(['TELEGRAM', 'FACEBOOK', 'TIKTOK']);
    expect(posts.get('plan-image-tiktok-1-tiktok')).toMatchObject({
      platform: 'TIKTOK', mediaType: 'photo', mediaUrl: 'https://example.com/poster.jpg',
      videoUrl: '', publishMode: 'TIKTOK_DIRECT_POST',
    });
    expect(posts.get('plan-image-tiktok-1-tiktok').directPostOptions).toMatchObject({
      consent: true, privacyLevel: 'PUBLIC_TO_EVERYONE', ownBrand: true,
    });
  });

  it('never queues a video if speech has not passed review', async () => {
    const { db, posts } = fakeDb({ userId: 'owner', type: 'video', status: 'PROCESSING', autoPublishDestinations: true, speechVerification: { passed: false } });
    expect(await queueContentPlanDestinations(db, 'video-1', 'https://example.com/video.mp4', {})).toMatchObject({ skipped: 'speech_not_verified' });
    expect(posts.size).toBe(0);
  });

  it('queues all eligible destinations when original narration has a close Khmer transcript', async () => {
    const { db, posts } = fakeDb({
      userId: 'owner', type: 'video', status: 'PROCESSING', autoPublishDestinations: true,
      voiceOverMode: 'edge-seedance', narrationAudio: { mediaUrl: 'https://example.com/voice.mp3' },
      speechVerification: { passed: false, method: 'transcript-comparison', similarity: 0.867 },
      imageFallbackReason: 'Review lip sync', tiktokDirectPostConsent: true, topic: 'Video',
    });
    const result = await queueContentPlanDestinations(db, 'close-video', 'https://example.com/video.mp4', {});
    expect(result.queued).toEqual(['TELEGRAM', 'YOUTUBE', 'FACEBOOK', 'TIKTOK']);
    expect(posts.size).toBe(4);
  });

  it('rearms exact cancelled outbox rows for an active generated video', async () => {
    const mediaUrl = 'https://example.com/video.mp4';
    const { db, posts } = fakeDb({ userId: 'owner', type: 'video', status: 'PROCESSING', autoPublishDestinations: true,
      speechVerification: { passed: true }, topic: 'Video' });
    posts.set('plan-rearm-video-telegram', { userId: 'owner', groupId: 'plan-rearm-video', content: 'Video',
      platform: 'TELEGRAM', mediaUrl, status: 'CANCELLED', cancelledReason: 'Content Plan was replaced.' });
    const result = await queueContentPlanDestinations(db, 'rearm-video', mediaUrl, {});
    expect(result.queued).toContain('TELEGRAM');
    expect(posts.get('plan-rearm-video-telegram')).toMatchObject({ status: 'PENDING', cancelledReason: null });
  });

  it('queues a verified video once per destination', async () => {
    const { db, posts } = fakeDb({
      userId: 'owner', type: 'video', status: 'PROCESSING', autoPublishDestinations: true,
      speechVerification: { passed: true }, tiktokDirectPostConsent: true,
      tiktokCommercialDisclosure: true, tiktokOwnBrand: true, duration: 8, topic: 'Video',
    });
    const first = await queueContentPlanDestinations(db, 'video-2', 'https://example.com/video.mp4', {});
    const second = await queueContentPlanDestinations(db, 'video-2', 'https://example.com/video.mp4', {});
    expect(first.queued).toEqual(['TELEGRAM', 'YOUTUBE', 'FACEBOOK', 'TIKTOK']);
    expect(second.queued).toEqual([]);
    expect(posts.size).toBe(4);
    expect(posts.get('plan-video-2-tiktok').directPostOptions).toMatchObject({ consent: true, privacyLevel: 'PUBLIC_TO_EVERYONE', ownBrand: true });
  });

  it('keeps all four video destinations on the owner and posting time chosen in the plan', async () => {
    vi.useFakeTimers().setSystemTime('2026-12-20T13:45:00Z');
    const due = '2026-12-20T14:00:00.000Z';
    const { db, posts } = fakeDb({
      userId: 'customer-2', type: 'video', status: 'PROCESSING', autoPublishDestinations: true,
      speechVerification: { passed: true }, tiktokDirectPostConsent: true,
      approvalDueAt: due, topic: 'Chosen campaign',
    });
    await queueContentPlanDestinations(db, 'month-video', 'https://example.com/video.mp4', {});
    for (const platform of ['telegram', 'youtube', 'facebook', 'tiktok']) {
      expect(posts.get(`plan-month-video-${platform}`)).toMatchObject({
        userId: 'customer-2', content: 'Chosen campaign', scheduledTime: due,
      });
    }
    expect(mock.telegramQueue.mock.calls[0][2].toISOString()).toBe(due);
    expect(mock.youtubeQueue.mock.calls[0][2].toISOString()).toBe(due);
    expect(mock.facebookQueue.mock.calls[0][1].toISOString()).toBe(due);
    expect(mock.tiktokQueue.mock.calls[0][2].toISOString()).toBe(due);
  });

  it('releases a matching legacy plan post from Telegram approval on retry', async () => {
    const { db, posts } = fakeDb({ userId: 'owner', type: 'image', status: 'PROCESSING', autoPublishDestinations: true, topic: 'Photo' });
    posts.set('plan-image-legacy-telegram', {
      userId: 'owner', content: 'Photo', platform: 'TELEGRAM', groupId: 'plan-image-legacy',
      sourcePlanItemId: 'image-legacy', mediaUrl: 'https://example.com/photo.jpg',
      status: 'AWAITING_APPROVAL', approvalRequired: true, approvalStatus: 'AWAITING_LINK',
    });
    await queueContentPlanDestinations(db, 'image-legacy', 'https://example.com/photo.jpg', {});
    expect(posts.get('plan-image-legacy-telegram')).toMatchObject({
      status: 'PENDING', approvalRequired: false, approvalStatus: 'BYPASSED',
    });
  });

  it('queues a new plan image for Telegram and Facebook without approval', async () => {
    const { db, posts } = fakeDb(
      { userId: 'owner', type: 'image', status: 'PROCESSING', autoPublishDestinations: true, approvalRequired: true, topic: 'Photo' },
      { telegramBotToken: 'owner-token', telegramChannelUrl: '@ownerchannel' },
    );
    mock.telegramQueue.mockImplementation(async () => {
      expect(posts.size).toBe(2);
      return true;
    });
    const result = await queueContentPlanDestinations(db, 'image-2', 'https://example.com/photo.jpg', {});
    expect(result.queued).toEqual(['TELEGRAM', 'FACEBOOK']);
    expect(posts.get('plan-image-2-telegram')).toMatchObject({ platform: 'TELEGRAM', mediaUrl: 'https://example.com/photo.jpg' });
    expect(posts.get('plan-image-2-facebook')).toMatchObject({ platform: 'FACEBOOK' });
    expect(posts.get('plan-image-2-telegram')).not.toHaveProperty('approvalRequired');
    expect(posts.get('plan-image-2-facebook')).not.toHaveProperty('approvalRequired');
    expect(mock.telegramQueue).toHaveBeenCalledOnce();
  });

  it('holds an early image post until the scheduled time', async () => {
    vi.useFakeTimers().setSystemTime('2026-11-09T05:56:00Z');
    const due = '2026-11-09T06:00:00.000Z';
    const { db, posts } = fakeDb({
      userId: 'owner', type: 'image', status: 'PROCESSING', autoPublishDestinations: true,
      approvalRequired: true, topic: 'Photo', approvalDueAt: due,
    });
    await queueContentPlanDestinations(db, 'early-image', 'https://example.com/photo.jpg', {});
    expect(posts.get('plan-early-image-telegram').scheduledTime).toBe(due);
    expect(mock.telegramQueue.mock.calls[0][2].toISOString()).toBe(due);
    expect(mock.facebookQueue.mock.calls[0][1].toISOString()).toBe(due);
  });

  it('queues a slow video post immediately after media is ready', async () => {
    vi.useFakeTimers().setSystemTime('2026-11-09T06:03:00Z');
    const due = '2026-11-09T06:00:00.000Z';
    const { db, posts } = fakeDb({
      userId: 'owner', type: 'video', status: 'PROCESSING', autoPublishDestinations: true,
      approvalRequired: true, topic: 'Video', approvalDueAt: due, speechVerification: { passed: true },
    });
    await queueContentPlanDestinations(db, 'late-video', 'https://example.com/video.mp4', {});
    expect(posts.get('plan-late-video-telegram').scheduledTime).toBe(due);
    expect(mock.telegramQueue.mock.calls[0][2].toISOString()).toBe('2026-11-09T06:03:01.000Z');
  });

  it('queues a linked account photo for Telegram publishing', async () => {
    const { db, posts } = fakeDb(
      { userId: 'customer', type: 'image', status: 'PROCESSING', autoPublishDestinations: true, approvalRequired: true, topic: 'Photo' },
      { telegramBotToken: 'invalid-customer-token', telegramChannelUrl: '@customerchannel' },
      { botOwnerId: 'bot-owner', telegramUserId: '123', chatId: '123' },
      { telegramBotToken: 'shared-token', telegramBotActive: true, telegramBotUsername: 'dgacademy_official_bot' },
    );
    const result = await queueContentPlanDestinations(db, 'image-3', 'https://example.com/photo.jpg', {});
    expect(result.queued).toContain('TELEGRAM');
    expect(posts.get('plan-image-3-telegram')).toMatchObject({ userId: 'customer', platform: 'TELEGRAM' });
    expect(posts.get('plan-image-3-telegram')).not.toHaveProperty('approvalRequired');
  });

  it('queues a Telegram destination without a bot login', async () => {
    const { db, posts } = fakeDb(
      { userId: 'customer', type: 'image', status: 'PROCESSING', autoPublishDestinations: true, approvalRequired: true, topic: 'Photo' },
    );
    const result = await queueContentPlanDestinations(db, 'image-4', 'https://example.com/photo.jpg', {});
    expect(result.queued).toContain('TELEGRAM');
    expect(posts.get('plan-image-4-telegram')).toMatchObject({ status: 'PENDING' });
    expect(posts.get('plan-image-4-telegram')).not.toHaveProperty('approvalRequired');
  });
});
