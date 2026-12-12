// Every image entry point (Agent, Poster, Plan and video presenter images)
// reaches the same provider call. Keep the final quality requirements here so
// scheduled generation cannot drift from interactive generation again.
export const imageQualityStandard = (prompt) => {
  const brief = String(prompt || '').trim();
  if (!brief) return brief;
  return `${brief}\n\nFINAL IMAGE QUALITY STANDARD:
- Preserve the exact requested subject, action, product, people, setting and selected visual style. A requested illustration stays illustrated; a requested photograph looks like a real camera image.
- Compose one unmistakable focal subject with intentional framing, balanced visual hierarchy, attractive context-appropriate lighting, harmonious color, believable depth and crisp high-detail texture. The requested product or task must remain recognizable at thumbnail size.
- Make all visible faces, eyes, hands, bodies and materials anatomically and physically credible. Keep the important subject sharp and unobstructed; avoid blur, haze, plastic skin, distorted objects, duplicate limbs and generic stock-photo posing.
- Use only props and background details that belong to the requested scene. Do not invent unrelated people, products, symbols, slogans, labels, watermarks or logos. Keep screens and signs free of generated lettering; exact brand text is applied separately by the app.
- If reference images are supplied, preserve their subject identity, product shape, colors and material details. Do not replace the referenced product or person with a generic substitute.
- Respect the requested aspect ratio and leave room for later typography only when the brief explicitly asks for it. Never draw a poster frame, headline or CTA into the generated source image.`;
};
