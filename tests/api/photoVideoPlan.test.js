import { describe, expect, it } from 'vitest';
import { buildPhotoVideoPlanPrompt, parsePhotoVideoPlan } from '../../api/_photoVideoPlan.js';

describe('photo-aware video planning', () => {
  it('keeps a selected style and narrator gender while grounding actions in the uploaded photos', () => {
    const prompt = buildPhotoVideoPlanPrompt({ brief: 'Show how to serve this tea', duration: 16,
      voiceGender: 'Male', stylePreference: 'educational', businessContext: { keyOffer: 'tea drinks' } });
    expect(prompt).toContain('Use educational; the user chose it');
    expect(prompt).toContain('Male');
    expect(prompt).toContain('attached user photos');
    expect(prompt).toContain('do not make that person lip-sync');
    expect(prompt).toContain('Show how to serve this tea');
  });

  it('requires a usable visual plan and ordered actions before paid generation', () => {
    expect(parsePhotoVideoPlan({ visualBrief: 'generic video', narrationBrief: 'buy now', photoSummary: 'a box', sceneBeats: [] })).toBeNull();
    expect(parsePhotoVideoPlan({
      visualBrief: 'A real red tea bottle stands on a cafe counter. A hand turns it toward camera, sets it beside a glass, and pours the tea under warm daylight.',
      narrationBrief: 'Describe the tea bottle and preparation visible in the photo without promising results.',
      photoSummary: 'A red tea bottle on a cafe counter.',
      sceneBeats: ['Turn the bottle toward camera', 'Pour tea into the glass'],
      styleId: 'quick-demo',
    })).toMatchObject({ styleId: 'quick-demo', sceneBeats: ['Turn the bottle toward camera', 'Pour tea into the glass'] });
  });
});
