import { redactSecrets } from './_openrouter.js';

export async function generateGeminiSpeech({ input, voice = 'alloy', performanceStyle = '', context = '', voiceOverride, deliveryStyle = 'conversational' }) {
  void context;
  const key = process.env.OPEN_ROUTER_API_KEY || process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error('OPEN_ROUTER_API_KEY is not configured on the server.');
  const text = String(input || '').trim();
  if (!text || text.length > 5000) throw new Error('Speech text must contain 1–5000 characters.');
  const model = process.env.OPEN_ROUTER_TTS_GEMINI_MODEL || 'google/gemini-3.8-flash-tts';
  if (!/^google\/gemini-[\w.-]+-tts(?:-preview)?$/.test(model)) throw new Error('Invalid OpenRouter Gemini TTS model configuration.');
  const requestedVoice = String(voice || '').trim().toLowerCase();
  // voiceOverride bypasses the keyword heuristic below entirely -- used by the
  // AI Agent conversation path, which always wants the exact Aoede/Achird pair
  // the natural-sounding-voice comparison settled on, not the narration voices.
  const voiceName = voiceOverride || (['male', 'onyx', 'echo', 'ash', 'ballad', 'charon'].includes(requestedVoice)
    || requestedVoice.includes('piseth')
    ? 'Charon'
    : 'Kore');
  const style = String(performanceStyle).trim()
    || (deliveryStyle === 'news'
      ? 'Composed, clear news explanation at a moderate human pace with brief clause pauses and natural emphasis.'
      : 'Warm, clear conversational delivery at a normal, brisk everyday speaking speed -- like talking to a friend, not reciting slowly or dragging out words -- with crisp, distinct enunciation of every Khmer syllable so each word is still easy to make out.');
  const delivery = deliveryStyle === 'news'
    ? 'Sound like a real person explaining a news story to one listener: grounded, clear, composed and attentive. If the script is Khmer, use natural Cambodian pronunciation. Speak at a moderate, flowing pace with natural pitch movement, gently emphasize the important facts, and leave a brief breath-sized pause at meaningful clause boundaries. End sentences with a settled tone. Avoid a sales pitch, theatrical announcer voice, exaggerated excitement, sing-song rhythm, robotic monotone, and pauses after individual words.'
    : 'Sound like a real person talking directly to one customer: use spontaneous breath, varied intonation, gentle emphasis on meaningful words, and a clear settled ending. Use a natural everyday social-video tempo, never faster than clear pronunciation allows. Do not use a slow measured AI/announcer cadence, drag out words, pause after each word, or add long dramatic gaps; do not rush or garble words either. Follow the meaning of the script rather than exaggerating every phrase. Vocal age: sound like a young Cambodian adult in their early-to-mid 20s -- a bright, light, energetic voice, not a deep, slow, gravelly, or aged/elderly-sounding one.';
  // Keep scene notes and brand context out of the audio provider's input: when
  // those appear alongside a script, a bad take can speak the instructions.
  // The script itself supplies the meaning needed for natural emphasis.
  const prompt = `Speak only the words after SCRIPT, exactly as written. Use native Cambodian Khmer for Khmer text and pronounce phonetic Khmer spellings as written. Do not translate, add words, or speak these directions. Let the meaning shape the tone: questions sound curious, concern sounds serious, and joyful lines sound warmer; keep it natural and restrained. Pronounce every syllable and word ending clearly. ${delivery}\nDelivery: ${style.replace(/\s+/g, ' ').slice(0, 1000)}\nSCRIPT:\n${text}`;
  const response = await fetch('https://openrouter.ai/api/v1/audio/speech', {
    method: 'POST', signal: AbortSignal.timeout(120000),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    // Gemini accepts delivery directions in its input prompt. Do not send
    // OpenAI-only instructions parameters to the Google provider.
    body: JSON.stringify({ model, input: prompt, voice: voiceName, response_format: 'pcm' }),
  });
  if (!response.ok) {
    const message = await response.text().catch(() => 'Provider error');
    throw new Error(redactSecrets(`OpenRouter Gemini TTS failed (${response.status}): ${message.replaceAll(key, '[redacted]').slice(0, 400)}`));
  }
  const contentType = response.headers.get('content-type') || '';
  if (!/^audio\/(?:pcm|L16)(?:;|$)/i.test(contentType)) throw new Error('Unsupported OpenRouter Gemini audio format.');
  // Gemini PCM is mono signed 16-bit at 24 kHz; honor an explicit rate header.
  const rates = [Number(contentType.match(/rate=(\d+)/)?.[1] || 24000)];
  if (rates[0] < 8000 || rates[0] > 48000) throw new Error('Unsupported Gemini sample rate.');
  const pcm = Buffer.from(await response.arrayBuffer());
  if (!pcm.length || pcm.length % 2) throw new Error('Invalid Gemini PCM audio.');
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rates[0], 24); header.writeUInt32LE(rates[0] * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return { audioUrl: `data:audio/wav;base64,${Buffer.concat([header, pcm]).toString('base64')}`, duration: pcm.length / (rates[0] * 2), provider: 'gemini', gateway: 'openrouter', generationId: response.headers.get('x-generation-id'), model, voice: voiceName };
}
