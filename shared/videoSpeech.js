export const wantsSilentVideo = (prompt = '') => /\b(?:silent|no (?:speech|voice(?![- ]over| replacement)|narration(?! replacement)|talking|dialogue))\b|គ្មានសំឡេង|មិនបាច់និយាយ/i.test(prompt);

// Shared verbatim by every prompt that asks an LLM to write a Khmer narration
// script (the daily content calendar, the Facebook-scan outreach video plan,
// the chat-driven video assistant, and createKhmerNarration's own retry) so a
// future edit to one can't silently leave the others un-hardened again -- that
// exact drift is what let two of these keep leaving English loanwords unspelled
// after the first one was fixed.
export const KHMER_SCRIPT_ONLY_INSTRUCTION = 'Write every word in Khmer script only -- spell out any English word, abbreviation or number phonetically in Khmer letters (for example AI as "អេ អាយ") instead of leaving Latin letters, because the Khmer-only text-to-speech voice cannot read Latin script and will switch languages mid-sentence on any word left unspelled.';
export const KHMER_VIDEO_COPY_DIRECTION = 'Sound like a Cambodian person explaining something useful to a friend. Start with a specific observation or practical action from the scene, then add one concrete detail the viewer can see or use. Let the final words follow naturally from that detail; do not force a sales call to action. Use familiar spoken Khmer, not translated marketing phrases, generic greetings, vague praise, invented offers or repeated ideas. For cooking videos, explain a real cooking step rather than selling the food.';

// KHMER_VIDEO_COPY_DIRECTION alone still reads the same way across different
// generations for similar-sounding products, because it always points the
// model at the same single opening move. This rotates just the emotional/
// delivery angle on top of that fixed direction so repeated videos for
// similar scenes don't all come out sounding identical. Picked fresh per
// narration render -- callers append the result, they never cache it.
const KHMER_VIDEO_ANGLE_VARIANTS = [
  'Lead with quiet curiosity about what happens next in the scene.',
  'Lead with a short, relatable comparison to an everyday moment.',
  'Lead with calm confidence in the result the viewer can see.',
  'Lead with a warm, personal tone, as if sharing a useful tip.',
  'Lead with genuine enthusiasm about the one specific detail shown.',
  'Lead with a plain, matter-of-fact statement of what this does.',
];
export const khmerVideoAngleVariant = () => KHMER_VIDEO_ANGLE_VARIANTS[Math.floor(Math.random() * KHMER_VIDEO_ANGLE_VARIANTS.length)];

export function isKhmerOnlyNarration(value) {
  const script = String(value || '').trim();
  return /\p{Script=Khmer}/u.test(script)
    && ![...script].some((character) => (/\p{L}/u.test(character) && !/\p{Script=Khmer}/u.test(character)) || /\p{N}/u.test(character));
}

// Quoted dialogue supports mixed languages, numbers and punctuation. Legacy
// unquoted dialogue ends at a sentence boundary, newline or stage direction.
export function extractVideoDialogue(prompt = '') {
  const lines = [];
  const visual = prompt.replace(/(?:says?|dialogue)\s+in\s+Khmer\s*:\s*(?:"([^"\n]*)"|“([^”\n]*)”|([^\n(។!?]+[។!?]?))/giu, (match, straight, curly, plain) => {
    const line = (straight ?? curly ?? plain ?? '').trim();
    if (!/[\u1780-\u17ff]/u.test(line)) return match;
    lines.push(line);
    return 'speaks to the camera';
  });
  return { script: lines.join(' '), visual };
}

// A visual brief sometimes arrives with stale speech directions (for example an
// English hook copied into a visual prompt). When an audio reference is supplied,
// those words compete with the waveform and can make the face articulate English
// while the final soundtrack is Khmer. Keep only production/visual direction for
// the audio-driven generation request.
export function visualOnlyVideoPrompt(prompt = '') {
  return extractVideoDialogue(String(prompt))
    .visual
    .replace(/^\s*(?:hook|dialogue|spoken (?:line|words)|voice[- ]?over|narration|audio direction)\s*:\s*.*$/gimu, '')
    // An audio-reference video must not contain a second, text-inferred speech
    // source. Remove ordinary English speaking clauses too (not only the legacy
    // "speaks in English" form below), otherwise the video model can animate
    // the mouth from those English semantics while the browser later muxes the
    // authoritative Khmer narration track.
    .replace(/\b(?:speaks?|says?|talks?|narrates?|explains?|discusses?|announces?|mentions?|asks?|tells?)\b[^.\n]*[.\n]?/giu, 'faces the camera. ')
    .replace(/\b(?:speaks?|says?|talks?|narrates?)\s+(?:in\s+)?(?:English|Khmer|Cambodian Khmer)\b[^.\n]*[.\n]?/giu, 'faces the camera. ')
    .replace(/\b(?:English|Khmer|Cambodian Khmer)\s+(?:dialogue|speech|narration|voice[- ]?over)\b[^.\n]*[.\n]?/giu, '')
    .replace(/\b(?:include|use|generate|add)\s+(?:natural\s+)?spoken narration\b[^.\n]*[.\n]?/giu, '')
    // Speaking-shot motion follows the real-time narration. Remove cinematic
    // slow-motion directions inherited from generic product-video prompts;
    // otherwise Seedance tends to stretch one gesture over most of the clip.
    .replace(/\b(?:slow|slowly|gentle|gently)\s+(?:camera\s+)?(?:push(?:-?in)?|pull(?:-?out)?|dolly(?:-?in|-?out)?|pan|tilt|zoom|orbit|movement)\b/giu, 'stable camera')
    .replace(/\b(?:cinematic\s+)?slow[- ]motion\b/giu, 'real-time motion')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Keep spoken text outside visual translation. A failed placeholder round trip
// falls back to the original request rather than changing the user's words.
export async function preserveKhmerDuringTranslation(prompt, translate) {
  const parts = [];
  const masked = prompt.replace(/[\u1780-\u17ff\u200b]+/gu, text => {
    const token = `__KHMER_${parts.length}__`;
    parts.push({ token, text });
    return token;
  });
  const translated = await translate(masked);
  if (typeof translated !== 'string' || parts.some(({token}) => translated.split(token).length !== 2)) return prompt;
  if (parts.some((part, i) => i > 0 && translated.indexOf(part.token) < translated.indexOf(parts[i-1].token))) return prompt;
  return parts.reduce((text, part) => text.replace(part.token, part.text), translated);
}

export function splitKhmerScript(text, durations) {
  if (!durations.length || durations.some(d => ![4, 6, 8].includes(d))) throw new Error('Invalid speech segment durations.');
  const sceneLines = String(text).trim().split(/\n\s*\n/u).map((line) => line.trim()).filter(Boolean);
  if (durations.length > 1 && sceneLines.length === durations.length) return sceneLines;
  if (durations.length === 2) {
    const sentences = String(text).trim().match(/[^។!?]+[។!?]?/gu)?.map((line) => line.trim()).filter(Boolean) || [];
    if (sentences.length > 1) {
      const halfway = String(text).trim().length / 2;
      let bestIndex = 1;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (let index = 1; index < sentences.length; index += 1) {
        const distance = Math.abs(sentences.slice(0, index).join(' ').length - halfway);
        if (distance < bestDistance) { bestDistance = distance; bestIndex = index; }
      }
      return [sentences.slice(0, bestIndex).join(' '), sentences.slice(bestIndex).join(' ')];
    }
  }
  const tokens = [...new Intl.Segmenter('km', { granularity: 'word' }).segment(text.trim())].map(s => s.segment);
  const lines = durations.map(() => '');
  let index = 0;
  for (const token of tokens) {
    // Planning budget only; the generated Edge audio is measured separately
    // before the video job starts. Khmer code points include many vowel and
    // combining signs, so eight code points per second made natural scripts
    // noticeably too short for the clip.
    while (index < lines.length && (lines[index] + token).trim().length > durations[index] * 12) index++;
    if (index === lines.length) throw new Error('អត្ថបទនិយាយវែងពេក។ សូមបន្ថយអត្ថបទ ឬជ្រើសវីដេអូវែងជាងនេះ។');
    lines[index] += token;
  }
  return lines.map(s => s.trim());
}

export function nativeSpeechPrompt(visual, script, gender = 'Female', performanceStyle = '') {
  const male = gender === 'Male';
  const presenter = male ? 'young adult Cambodian man age 18 to 25' : 'young adult Cambodian woman age 18 to 25';
  const voice = male
    ? 'an unmistakably adult Cambodian male voice with a natural masculine pitch and resonance'
    : 'an unmistakably adult Cambodian female voice with a natural feminine pitch and resonance';
  const delivery = String(performanceStyle || '').trim();
  return `${extractVideoDialogue(visual).visual}\n\nAUDIO DIRECTION: Generate audio together with the video. ${script
    ? `Cast exactly one primary ${presenter}; never depict any visible person outside the 18-to-25 age range. Give the primary speaker a friendly, polished, work-ready appearance with clean, tasteful modern company-office attire such as a neat collared shirt or modest blouse with a fitted blazer. Match the scene naturally to the activity: use only the presenter for a solo task, or include relevant coworkers or customers for teamwork, a meeting, service or a product demonstration. When included, supporting people stay clearly visible and in sharp focus, genuinely engaged in the scene with the primary speaker -- collaborating at the same table, looking at the same screen, actively working alongside them -- not blurred, distant or pushed into soft background filler; camera framing and the primary speaker's central position make clear who is speaking, but the others are real, present, in-focus parts of the shot. Supporting people never speak or visibly articulate the dialogue. The visible primary speaker's face, body and voice must all match that sex consistently. Use ${voice}; never substitute an androgynous voice, a childlike voice, or a voice of the other sex. The primary presenter speaks directly to the camera and says exactly in Cambodian Khmer: ${JSON.stringify(script)}. The primary presenter is the only source of the voice. Generate the voice, breathing, facial performance and mouth movements together in the original video; do not add off-camera narration or a separate voice-over. Use crisp native Cambodian Khmer pronunciation at a normal brisk everyday conversational pace. Do not speak slowly, stretch vowels, insert long dramatic pauses, rush, sing or recite. Use only brief natural pauses at phrase boundaries and finish every word clearly. ${delivery ? `PERFORMANCE DIRECTION: ${delivery}. ` : ''}Synchronize the primary speaker's lips, jaw and facial motion precisely with every spoken word. Show one continuous believable task relevant to the topic instead of a static pose. Use lively, professional facial expressions and derive two small purposeful hand or task gestures from the meaning of the spoken clauses, with relaxed movement between phrases, natural blinking and subtle weight shifts. Time each action to begin with its related phrase and settle when that phrase ends. Avoid generic waving, repeated nodding, pointing at empty space, random hand motion, oversized movements, frozen poses and theatrical reactions. Preserve a relaxed upright posture and keep clear visual focus on the speaker in one continuous stable shot. No additional dialogue, subtitles, captions, text, music, montage or slow motion.`
    : 'No speech or dialogue in this segment; ambient sound only.'}`;
}

export function compareKhmerTranscript(expected, actual) {
  // Khmer STT often writes spoken English abbreviations and brand names in
  // Latin letters. Treat only these known spoken equivalents as the same words;
  // keep the surrounding Khmer comparison strict.
  const clean = s => String(s || '').normalize('NFC')
    .replace(/អេ\s*អាយ/gu, 'AI')
    .replace(/ឌីជី\s*អា[កខ]ាដេមី/gu, 'DG Academy')
    .toLowerCase()
    .replace(/[\p{P}\p{Z}\s\u200b]/gu, '');
  const a = [...clean(expected)], b = [...clean(actual)];
  if (!a.length || !b.length || !/[\u1780-\u17ff]/u.test(actual)) return { passed: false, similarity: 0 };
  let row = Array.from({length: b.length + 1}, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j-1]+1, row[j]+1, row[j-1]+(a[i-1] === b[j-1] ? 0 : 1));
    row = next;
  }
  const similarity = 1 - row[b.length] / Math.max(a.length, b.length);
  return { passed: similarity >= 0.9, similarity };
}
