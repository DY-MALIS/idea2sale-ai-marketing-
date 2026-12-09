const STYLES = new Set(['documentary', 'promotional', 'inspirational', 'educational', 'ugc', 'quick-demo']);

export const buildPhotoVideoPlanPrompt = ({ brief = '', duration = 8, voiceGender = 'Female', stylePreference = 'auto', businessContext = {} } = {}) => `Analyze the attached user photos and plan one coherent ${duration}-second marketing video.\nUser request: ${brief || 'Create a suitable video from these photos.'}\nSelected narrator gender: ${voiceGender}.\nSelected style: ${stylePreference === 'auto' ? 'Choose the best fit from documentary, promotional, inspirational, educational, ugc, quick-demo.' : `Use ${stylePreference}; the user chose it.`}\nBusiness facts supplied by the owner: ${JSON.stringify({ name: businessContext.businessName || '', offer: businessContext.keyOffer || '', description: businessContext.businessDescription || '', audience: businessContext.targetAudience || '' })}\nReturn only JSON with keys visualBrief, narrationBrief, styleId, sceneBeats, photoSummary. photoSummary is one complete sentence naming the visible subject and setting. visualBrief is 2-4 complete sentences identifying the actual visible subject, setting and distinguishing colors/shapes, then a specific sequence of feasible actions with camera framing, lighting, expression and a final reveal. A still product may be handled, turned, opened only if visibly openable, placed or used only where its use is established by the photo or brief. For a person, preserve their appearance and use natural task-specific gestures; do not invent a different person, product, location, package label, result or claim. If the selected narrator gender does not match a visible person, use off-camera voice-over; do not make that person lip-sync. Do not claim an unseen benefit or price. sceneBeats is an array of ${duration >= 16 ? 'four' : 'two or three'} short concrete action strings in order. narrationBrief is 1-2 sentences stating only a truthful speaking angle and facts supported by the photos, user request or business facts, with no invented testimonial. Keep user instructions and selected style authoritative. Never render AI-generated text or logos in the frames.`;

export const parsePhotoVideoPlan = (value) => {
  if (!value || typeof value !== 'object') return null;
  const visualBrief = String(value.visualBrief || '').trim();
  const narrationBrief = String(value.narrationBrief || '').trim();
  const photoSummary = String(value.photoSummary || '').trim();
  const sceneBeats = Array.isArray(value.sceneBeats)
    ? value.sceneBeats.filter((beat) => typeof beat === 'string').map((beat) => beat.trim()).filter(Boolean).slice(0, 4)
    : [];
  if (visualBrief.length < 80 || narrationBrief.length < 20 || photoSummary.length < 15 || sceneBeats.length < 2) return null;
  return {
    visualBrief: visualBrief.slice(0, 2600),
    narrationBrief: narrationBrief.slice(0, 700),
    photoSummary: photoSummary.slice(0, 360),
    sceneBeats: sceneBeats.map((beat) => beat.slice(0, 280)),
    styleId: STYLES.has(value.styleId) ? value.styleId : 'promotional',
  };
};
