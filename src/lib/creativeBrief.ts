import type { User } from 'firebase/auth';
import type { BusinessBranding } from './businessBranding';

export const isShortCreativeBrief = (brief: string): boolean => {
  const text = brief.trim();
  return text.length > 0 && text.length < 120 && !text.includes('\n');
};

export async function expandCreativeBrief({
  brief, mode, look, user, isDemoMode, businessContext, constraints = '', referenceImageDataUrl = '',
}: {
  brief: string;
  mode: 'image' | 'poster' | 'video';
  look: string;
  user: User | null;
  isDemoMode: boolean;
  businessContext: BusinessBranding;
  constraints?: string;
  referenceImageDataUrl?: string;
}): Promise<string> {
  if (!isShortCreativeBrief(brief) && !(referenceImageDataUrl && !brief.trim())) return brief;
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => controller.abort(), 18_000);
  try {
    const idToken = await user?.getIdToken();
    const response = await fetch('/api/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}) },
      body: JSON.stringify({
        action: 'promptWrite', mode, subject: brief, look, details: constraints, language: 'en',
        ...(referenceImageDataUrl ? { referenceImage: referenceImageDataUrl } : {}),
        businessContext: isDemoMode ? businessContext : undefined,
      }),
      signal: controller.signal,
    });
    if (!response.ok) return brief;
    const data = await response.json();
    const expanded = String(data?.text || '').trim();
    if (expanded.length < 80) return brief;
    return brief.trim()
      ? `${expanded}\nOriginal user request (keep this subject and every stated constraint): ${brief}`
      : expanded;
  } catch (error) {
    console.warn('Creative brief expansion failed; using the original brief:', error);
    return brief;
  } finally {
    globalThis.clearTimeout(timeout);
  }
}
