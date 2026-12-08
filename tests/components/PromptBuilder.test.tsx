import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import PromptBuilder, { composePrompt } from '../../src/components/PromptBuilder';

const foodSelection = {
  category: 'food', look: 'Cinematic key visual', mood: 'warm', lighting: 'golden',
  camera: 'closeup', colors: 'vibrant', subject: 'អាម៉ុកត្រី', details: '',
  foodVideoType: 'process', foodVideoStyle: 'khmer',
};

describe('PromptBuilder', () => {
  it('shows selectable topics and styles in image and video forms', () => {
    for (const mode of ['image', 'poster', 'video'] as const) {
      const html = renderToStaticMarkup(<PromptBuilder mode={mode} language="en" compact={mode === 'poster'} onPromptChange={() => {}} onGenerate={() => {}} />);
      expect(html).toContain(mode === 'poster' ? 'What is it about?' : 'What are you promoting?');
      expect(html).toContain('Food');
      expect(html).toContain('Cinematic ad');
      expect(html).toContain(`Prompt + ${mode === 'image' ? 'image' : mode}`);
    }
  });

  it('puts the chosen food activity and Khmer kitchen style into the generated eight-second prompt', () => {
    const prompt = composePrompt(foodSelection, 'video');
    expect(prompt).toContain('ingredients being prepared');
    expect(prompt).toContain('traditional Khmer kitchen');
    expect(prompt).toContain('8 seconds');
    expect(prompt).toContain('អាម៉ុកត្រី');
  });

  it('uses a described reference style without asking the model to copy its branding', () => {
    const prompt = composePrompt({ ...foodSelection, inspiration: 'warm Pinterest cafe poster with cocoa tones' }, 'image');
    expect(prompt).toContain('warm Pinterest cafe poster with cocoa tones');
    expect(prompt).toContain('do not copy a brand, logo, text or exact artwork');
  });
});
