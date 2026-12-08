import { afterEach, describe, expect, it, vi } from 'vitest';
import { expandCreativeBrief, isShortCreativeBrief } from '../../src/lib/creativeBrief';
import type { BusinessBranding } from '../../src/lib/businessBranding';

const businessContext = { businessName: 'Mango House', keyOffer: 'fresh mango drinks' } as BusinessBranding;

afterEach(() => vi.unstubAllGlobals());

describe('short creative briefs', () => {
  it('expands a short request, keeps the original subject, and sends the chosen voice constraint', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ text: 'A vivid mango drink campaign scene with natural light, fresh ingredients, dynamic hands, and a crisp product reveal in a modern cafe.' }) });
    vi.stubGlobal('fetch', fetchMock);
    const result = await expandCreativeBrief({
      brief: 'mango drink', mode: 'video', look: 'cinematic', constraints: 'female speaker',
      user: { getIdToken: async () => 'test-token' } as never,
      isDemoMode: false, businessContext,
    });
    expect(result).toContain('Original user request (keep this subject and every stated constraint): mango drink');
    const request = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(request).toMatchObject({ action: 'promptWrite', subject: 'mango drink', details: 'female speaker', mode: 'video' });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer test-token');
    expect(request.businessContext).toBeUndefined();
  });

  it('leaves a detailed brief unchanged without another AI call', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const brief = 'A carefully described original product scene with a clear foreground and background, deliberate natural lighting, authentic packaging, a person demonstrating it, and a final reveal.';
    expect(isShortCreativeBrief(brief)).toBe(false);
    expect(await expandCreativeBrief({ brief, mode: 'image', look: 'photo', user: null, isDemoMode: false, businessContext })).toBe(brief);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the original brief if planning fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unavailable')));
    expect(await expandCreativeBrief({ brief: 'mango drink', mode: 'image', look: 'photo', user: null, isDemoMode: true, businessContext })).toBe('mango drink');
  });

  it('can plan from an uploaded photo when the user writes no prompt', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ text: 'A premium mango drink on a clean cafe counter, with rich natural light and a clear product close-up throughout the short video.' }) });
    vi.stubGlobal('fetch', fetchMock);
    const result = await expandCreativeBrief({
      brief: '', mode: 'video', look: 'commercial', user: null, isDemoMode: true,
      businessContext, referenceImageDataUrl: 'data:image/jpeg;base64,AAAA',
    });
    expect(result).toContain('mango drink');
    const request = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(request.referenceImage).toBe('data:image/jpeg;base64,AAAA');
  });
});
