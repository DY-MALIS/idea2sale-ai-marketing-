import { describe, expect, it } from 'vitest';
import { liveVoiceLanguageInstruction } from '../../api/_liveVoiceInstruction.js';

describe('live voice language guidance', () => {
  it('answers in the language of each spoken turn, including language switches', () => {
    const instruction = liveVoiceLanguageInstruction('auto');
    expect(instruction).toMatch(/same language the caller used for that turn/);
    expect(instruction).toMatch(/Thai, Chinese, French, Spanish/);
    expect(instruction).toMatch(/switch your spoken reply on that very turn/);
    expect(instruction).toMatch(/mixed-language speech/);
    expect(instruction).toMatch(/Hindi/);
    expect(instruction).toMatch(/independently of the app interface language/);
    expect(instruction).toMatch(/romanized Khmer/);
    expect(instruction).toMatch(/Determine the language anew on each spoken turn/);
  });

  it('honors a chosen speech language', () => {
    expect(liveVoiceLanguageInstruction('km')).toMatch(/Answer aloud in natural Cambodian Khmer/);
    expect(liveVoiceLanguageInstruction('en')).toMatch(/Answer aloud in natural English/);
  });
});
