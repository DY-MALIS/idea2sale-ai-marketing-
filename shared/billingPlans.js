// USD list prices. Video limits are credits per billing month: one standard
// 8-second clip costs 1 credit; Khmer presenter/narration costs 2 credits.
// Other limits count starts/requests, not successful provider results.
export const BILLING_PLANS = Object.freeze({
  free: Object.freeze({ priceUsd: 0, limits: Object.freeze({ text: 10, image: 2, video: 0, music: 0 }) }),
  starter: Object.freeze({ priceUsd: 19, limits: Object.freeze({ text: 60, image: 25, video: 20, music: 5 }) }),
  pro: Object.freeze({ priceUsd: 49, limits: Object.freeze({ text: 180, image: 80, video: 50, music: 20 }) }),
  business: Object.freeze({ priceUsd: 99, limits: Object.freeze({ text: 350, image: 180, video: 100, music: 50 }) }),
});

export const videoCreditCost = ({ khmerSpeech = false } = {}) => khmerSpeech ? 2 : 1;

export const BILLABLE_TEXT_ACTIONS = new Set([
  'copywriter', 'socialAgent', 'editContentPlan', 'adsStrategy', 'adsCreative',
  'adsScalingAdvice', 'productImageAnalyze', 'productResearch',
  'competitorTracker', 'brandSentiment', 'extractBusinessIntro',
  'refreshBusinessKnowledge', 'extractContentPlan', 'facebookIntelligenceScan',
  'plannerAuto', 'schedulerTrain', 'schedulerSuggest', 'schedulerDraft',
  'videoCaption', 'voiceAutomationCheck',
]);

export const billingCategoryForAction = (action) => {
  if (action === 'imageGenerate' || action === 'imageRefine') return 'image';
  if (action === 'videoGenerate') return 'video';
  if (action === 'musicStart') return 'music';
  return BILLABLE_TEXT_ACTIONS.has(action) ? 'text' : null;
};
