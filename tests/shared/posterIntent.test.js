import { describe, expect, it } from 'vitest';
import { imageEditScopeForPrompt, isAppreciationPoster } from '../../shared/posterIntent.js';

describe('poster and edit intent', () => {
  it('keeps appreciation requests away from generic product-ad scenes', () => {
    expect(isAppreciationPoster('Thank every participant and supporter at our gathering')).toBe(true);
    expect(isAppreciationPoster('សូមថ្លែងអំណរគុណដល់អ្នកចូលរួមកម្មវិធី')).toBe(true);
    expect(isAppreciationPoster('Show our new iced coffee bottle')).toBe(false);
  });

  it('treats a requested scene replacement as a substantial edit', () => {
    expect(imageEditScopeForPrompt('Replace this cafe scene with a group celebration')).toBe('scene');
    expect(imageEditScopeForPrompt('ប្ដូរឈុតទៅជាក្រុមអ្នកចូលរួម')).toBe('scene');
    expect(imageEditScopeForPrompt('Make only the background brighter')).toBe('detail');
    expect(imageEditScopeForPrompt('Make only the background brighter', 'scene')).toBe('scene');
  });
});
