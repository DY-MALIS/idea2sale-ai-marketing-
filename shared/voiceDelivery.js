export const deliveryForKhmerSegment = (segment) => {
  const text = String(segment || '');
  if (/សើច|ញញឹម|កំប្លែង/u.test(text)) return { emotion: 'amused', rate: '+3%', pitch: '+6Hz' };
  if (/បាត់|ចោរ|ស្លុត|ភ្ញាក់ផ្អើល/u.test(text)) return { emotion: 'concerned', rate: '-6%', pitch: '-3Hz' };
  if (/[?？]/u.test(text)) return { emotion: 'curious', rate: '-3%', pitch: '+7Hz' };
  if (/!/u.test(text)) return { emotion: 'emphatic', rate: '+4%', pitch: '+5Hz' };
  return { emotion: 'narrative', rate: '+0%', pitch: 'default' };
};

export const narrationEmotionDirection = (script) => {
  const text = String(script || '');
  if (/សើច|ញញឹម|កំប្លែង/u.test(text)) return 'Use a light, amused warmth that fits the words; do not laugh over the script.';
  if (/បាត់|ចោរ|ស្លុត|ភ្ញាក់ផ្អើល/u.test(text)) return 'Let the concern in the words show through a slightly more serious, attentive tone.';
  if (/[?？]/u.test(text)) return 'Ask the question with genuine curiosity, then let the ending settle naturally.';
  if (/!/u.test(text)) return 'Give the important phrase a small lift in energy without shouting.';
  return 'Explain the meaning to one listener with natural emphasis and a clear ending.';
};
