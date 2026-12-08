import { doc, getDocFromServer } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db } from './firebase';
import type { BusinessDirectoryEntry, BusinessProductImage, BusinessProfileData } from '../types';

export interface BusinessBranding {
  businessName: string;
  businessDescription: string;
  businessCategory: string;
  targetLocation: string;
  targetAudience: string;
  keyOffer: string;
  brandVoice: string;
  businessGoal: string;
  preferredCallToAction: string;
  businessKnowledgeBase: string;
  businessDocumentKnowledge: string;
  logoDataUrl: string;
  directory: BusinessDirectoryEntry[];
  productImages: BusinessProductImage[];
  telegramBotUsername: string;
  telegramBotActive: boolean;
  telegramChannelUrl: string;
  tiktokHandle: string;
  facebookPageUrl: string;
  websiteUrl: string;
  linkedinUrl: string;
}

const emptyBranding = (): BusinessBranding => ({ businessName: '', businessDescription: '', businessCategory: '', targetLocation: '', targetAudience: '', keyOffer: '', brandVoice: '', businessGoal: '', preferredCallToAction: '', businessKnowledgeBase: '', businessDocumentKnowledge: '', logoDataUrl: '', directory: [], productImages: [], telegramBotUsername: '', telegramBotActive: false, telegramChannelUrl: '', tiktokHandle: '', facebookPageUrl: '', websiteUrl: '', linkedinUrl: '' });

// AI drafts cached in this browser belong to the profile that created them.
// Keep the user's prompts, but clear generated output after a profile edit so
// another business's copy or strategy is not presented as the new profile's.
export function notifyBusinessProfileUpdated(ownerId: string): void {
  try {
    for (const name of ['copy_result', 'research_analysis', 'ads_strategy', 'ads_creative', 'ads_scaling_advice']) {
      localStorage.removeItem(`${name}_${ownerId}`);
    }
  } catch {
    // The in-memory views still refresh when browser storage is unavailable.
  }
  window.dispatchEvent(new Event('business-profile-updated'));
}

// Read at the moment an asset/script is generated. The main tabs stay mounted
// while Business Profile is edited, so mount-time state otherwise becomes stale.
export async function getLatestBusinessBranding(user: User | null, isDemoMode: boolean): Promise<BusinessBranding> {
  try {
    let profile: Partial<BusinessProfileData> | null = null;
    if (isDemoMode || !user) {
      profile = JSON.parse(localStorage.getItem('demo_business_profile') || 'null');
    } else {
      const snapshot = await getDocFromServer(doc(db, 'business_profiles', user.uid));
      profile = snapshot.exists() ? snapshot.data() as BusinessProfileData : null;
    }
    return {
      businessName: String(profile?.businessName || '').trim(),
      businessDescription: String(profile?.businessDescription || '').trim(),
      businessCategory: String(profile?.businessCategory || '').trim(),
      targetLocation: String(profile?.targetLocation || '').trim(),
      targetAudience: String(profile?.targetAudience || '').trim(),
      keyOffer: String(profile?.keyOffer || '').trim(),
      brandVoice: String(profile?.brandVoice || '').trim(),
      businessGoal: String(profile?.businessGoal || '').trim(),
      preferredCallToAction: String(profile?.preferredCallToAction || '').trim(),
      businessKnowledgeBase: String(profile?.businessKnowledgeBase || '').trim(),
      businessDocumentKnowledge: String(profile?.businessDocumentKnowledge || '').trim(),
      logoDataUrl: String(profile?.logoDataUrl || ''),
      directory: Array.isArray(profile?.directory) ? profile.directory : [],
      productImages: Array.isArray(profile?.productImages) ? profile.productImages : [],
      telegramBotUsername: String(profile?.telegramBotUsername || ''),
      telegramBotActive: Boolean(profile?.telegramBotActive),
      telegramChannelUrl: String(profile?.telegramChannelUrl || ''),
      tiktokHandle: String(profile?.tiktokHandle || ''),
      facebookPageUrl: String(profile?.facebookPageUrl || ''),
      websiteUrl: String(profile?.websiteUrl || ''),
      linkedinUrl: String(profile?.linkedinUrl || ''),
    };
  } catch (error) {
    console.error('Failed to load the latest business branding:', error);
    return emptyBranding();
  }
}

export function ensureBusinessInInboxMessage(message: string, businessName: string): string {
  const text = String(message || '').trim();
  const name = String(businessName || '').trim();
  if (!name || text.toLocaleLowerCase().includes(name.toLocaleLowerCase())) return text;
  if (/[ក-៿]/u.test(text)) {
    const sender = `ខ្ញុំមកពី ${name}។ `;
    return /^សួស្តី/u.test(text)
      ? text.replace(/^(សួស្តី(?:បង|លោក|លោកស្រី)?[!,។]?\s*)/u, `$1${sender}`)
      : `សួស្តី! ${sender}${text}`;
  }
  return `Hello! I’m reaching out from ${name}. ${text}`;
}
