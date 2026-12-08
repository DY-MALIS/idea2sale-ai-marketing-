import type { FacebookScanResult } from '../types';

const dedupeSavedLeads = (leads: FacebookScanResult['potentialLeads']) => {
  const normalized = (value: unknown) => String(value || '').trim().replace(/\/$/, '').toLocaleLowerCase();
  const phoneKey = (value: unknown) => {
    const digits = String(value || '').replace(/\D/g, '');
    if (/^8550[1-9]/.test(digits)) return `855${digits.slice(4)}`;
    if (/^0[1-9]/.test(digits)) return `855${digits.slice(1)}`;
    return digits;
  };
  return leads.filter((lead, index) => !leads.slice(0, index).some((previous) => {
    if (!normalized(lead.businessName) || normalized(lead.businessName) !== normalized(previous.businessName)) return false;
    if (!normalized(lead.evidenceSourceUrl) || normalized(lead.evidenceSourceUrl) !== normalized(previous.evidenceSourceUrl)) return false;
    if (lead.address && previous.address && normalized(lead.address) !== normalized(previous.address)) return false;
    if (lead.phone && previous.phone && phoneKey(lead.phone) !== phoneKey(previous.phone)) return false;
    return true;
  }));
};

export const normalizeFacebookScanHistoryResult = (
  raw: Partial<FacebookScanResult> | undefined,
): FacebookScanResult | null => {
  if (!raw || typeof raw !== 'object') return null;
  const insights = raw.customerInsights || ({} as Partial<FacebookScanResult['customerInsights']>);
  const hasValidActivityWindow = !!raw.activityWindow
    && /^\d{4}-\d{2}-\d{2}$/.test(String(raw.activityWindow.startDate || ''))
    && /^\d{4}-\d{2}-\d{2}$/.test(String(raw.activityWindow.endDate || ''));

  return {
    success: true,
    query: typeof raw.query === 'string' ? raw.query : '',
    profileSources: Array.isArray(raw.profileSources) ? raw.profileSources.filter((source) =>
      source && typeof source.label === 'string' && /^https?:\/\//i.test(source.url),
    ).slice(0, 3) : [],
    businessPresence: raw.businessPresence && typeof raw.businessPresence.businessName === 'string'
      ? {
          businessName: raw.businessPresence.businessName,
          matches: Array.isArray(raw.businessPresence.matches) ? raw.businessPresence.matches.filter((item) => /^https:\/\//i.test(item?.url || '')).slice(0, 12) : [],
          candidates: Array.isArray(raw.businessPresence.candidates) ? raw.businessPresence.candidates.filter((item) => /^https:\/\//i.test(item?.url || '')).slice(0, 12) : [],
        }
      : null,
    // Older history entries used a separate competitor-customer mode. It is
    // now one unified competitor scan with segments and seven-day activity.
    scanMode: raw.scanMode === 'competitor_customers' ? 'competitor_activity' : raw.scanMode,
    researchTarget: typeof raw.researchTarget === 'string' ? raw.researchTarget : undefined,
    audienceResearch: raw.audienceResearch === true,
    audienceSourceUrl: typeof raw.audienceSourceUrl === 'string' ? raw.audienceSourceUrl : undefined,
    audienceSources: Array.isArray(raw.audienceSources) ? raw.audienceSources.filter((source) => source && typeof source.label === 'string' && /^https:\/\//i.test(source.url)).slice(0, 8) : [],
    webBusinessesFound: typeof raw.webBusinessesFound === 'number' ? raw.webBusinessesFound : undefined,
    webSearchAvailable: typeof raw.webSearchAvailable === 'boolean' ? raw.webSearchAvailable : undefined,
    activityWindow: hasValidActivityWindow ? raw.activityWindow : undefined,
    customerInsights: {
      whatTheyBought: Array.isArray(insights.whatTheyBought) ? insights.whatTheyBought : [],
      whatTheyLike: Array.isArray(insights.whatTheyLike) ? insights.whatTheyLike : [],
      contentDesires: Array.isArray(insights.contentDesires) ? insights.contentDesires : [],
      targetPersonas: Array.isArray(insights.targetPersonas) ? insights.targetPersonas : [],
    },
    competitors: Array.isArray(raw.competitors) ? raw.competitors : [],
    marketTrends: Array.isArray(raw.marketTrends) ? raw.marketTrends : [],
    potentialLeads: Array.isArray(raw.potentialLeads) ? dedupeSavedLeads(raw.potentialLeads) : [],
    videoPlan: Array.isArray(raw.videoPlan) ? raw.videoPlan : [],
    summaryReport: typeof raw.summaryReport === 'string' ? raw.summaryReport : '',
  };
};
