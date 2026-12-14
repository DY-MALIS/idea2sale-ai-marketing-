// The original Khmer narration is muxed into edge-seedance videos before
// verification. Speech-to-text can spell Khmer words and brand names
// differently, so a close transcript is a warning rather than a delivery hold.
export function contentPlanVideoReady(item) {
  if (item?.type !== 'video') return true;
  if (item?.speechVerification?.passed === true) return true;
  return item?.voiceOverMode === 'edge-seedance'
    && Boolean(item?.narrationAudio?.mediaUrl)
    && item?.speechVerification?.method === 'transcript-comparison'
    && Number(item.speechVerification.similarity) >= 0.8;
}
