import { describe, expect, it } from 'vitest';
import { buildBusinessSystemPrompt, businessLinkAnswer } from '../../api/_telegramBusinessKnowledge.js';

const profile = {
  businessName: 'DGACADEMY',
  businessKnowledgeBase: 'DGACADEMY provides AI training and workshops.',
  businessDocumentKnowledge: 'Its mission is practical AI learning.',
  websiteUrl: 'https://www.thedgacademy.org/dashboard',
  facebookPageUrl: 'https://www.facebook.com/DGAcademyOfficial',
  telegramChannelUrl: '@aimarketingengine',
};

describe('Telegram business knowledge', () => {
  it('grounds the owner bot in saved knowledge and exact public links', () => {
    const prompt = buildBusinessSystemPrompt(profile, true);
    expect(prompt).toContain('DGACADEMY provides AI training');
    expect(prompt).toContain('Its mission is practical AI learning');
    expect(prompt).toContain(profile.websiteUrl);
    expect(prompt).toContain(profile.facebookPageUrl);
    expect(prompt).toContain('https://t.me/aimarketingengine');
  });
  it('answers saved Facebook and website link requests directly', () => {
    expect(businessLinkAnswer(profile, 'Link facebook របស់ DGACADEMY', true)).toBe(`Facebook: ${profile.facebookPageUrl}`);
    expect(businessLinkAnswer(profile, 'តើ website របស់ DGACADEMY មានលីងអ្វី?', true)).toBe(`Website: ${profile.websiteUrl}`);
    expect(businessLinkAnswer(profile, 'សុំlink', true)).toContain(profile.facebookPageUrl);
  });
  it('does not invent an unavailable link', () => {
    expect(businessLinkAnswer(profile, 'សុំ link TikTok', true)).not.toMatch(/https?:\/\//);
  });
});
