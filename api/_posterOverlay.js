import sharp from 'sharp';
import { fileURLToPath } from 'node:url';

// The image model supplies a photograph only. Pango's fontfile option shapes
// exact Khmer text in Vercel's fontless runtime.
const LATIN_FONT = fileURLToPath(new URL('../assets/fonts/Inter-Bold.ttf', import.meta.url));
const KHMER_FONT = fileURLToPath(new URL('../assets/fonts/KantumruyPro.ttf', import.meta.url));
const ACCENT = '#f97316';

const escapePango = (value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

const renderText = async (value, size, width) => {
  const khmer = /[\u1780-\u17ff]/u.test(value);
  return sharp({
    text: {
      text: `<span foreground="#ffffff">${escapePango(value)}</span>`,
      fontfile: khmer ? KHMER_FONT : LATIN_FONT,
      font: `${khmer ? 'Kantumruy Pro' : 'Inter'} Bold ${size}px`,
      rgba: true,
      ...(width ? { width: Math.floor(width), align: 'left' } : {}),
    },
  }).png().toBuffer({ resolveWithObject: true });
};

const fitText = async (value, preferredSize, minSize, maxHeight, width) => {
  let rendered;
  for (let size = preferredSize; size >= minSize; size -= 2) {
    rendered = await renderText(value, size, width);
    if (rendered.info.height <= maxHeight && rendered.info.width <= width) break;
  }
  return rendered;
};

export async function applyPosterTextOverlay(imageDataUrl, headline = '', cta = '') {
  const headlineText = String(headline).trim().slice(0, 80);
  const ctaText = String(cta).trim().slice(0, 30);
  if (!headlineText && !ctaText) return imageDataUrl;
  const match = String(imageDataUrl).match(/^data:([^;,]+);base64,(.+)$/);
  if (!match) return imageDataUrl;

  try {
    const source = Buffer.from(match[2], 'base64');
    const { width, height } = await sharp(source).metadata();
    if (!width || !height) return imageDataUrl;

    const margin = Math.round(width * 0.06);
    const contentWidth = width - margin * 2;
    const photo = await sharp(source)
      .resize(width, height, { fit: 'cover', position: 'attention' })
      .png().toBuffer();

    const ctaSize = Math.max(20, Math.round(width * 0.045));
    const ctaRender = ctaText
      ? await fitText(ctaText, ctaSize, Math.max(18, Math.round(ctaSize * 0.78)), height * 0.09, contentWidth * 0.82)
      : null;
    const ctaPaddingX = Math.round(width * 0.04);
    const ctaPaddingY = Math.round(width * 0.018);
    const pillWidth = ctaRender ? Math.min(contentWidth, ctaRender.info.width + ctaPaddingX * 2) : 0;
    const pillHeight = ctaRender ? ctaRender.info.height + ctaPaddingY * 2 : 0;
    const pillY = height - margin - pillHeight;
    const headlineY = Math.round(height * 0.12);
    const headlineWidth = Math.round(contentWidth * 0.78);
    const maxHeadlineHeight = Math.round(height * 0.29);
    const headlineRender = headlineText
      ? await fitText(headlineText, Math.round(width * 0.07), Math.max(22, Math.round(width * 0.038)), maxHeadlineHeight, headlineWidth)
      : null;

    const decoration = Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="top" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#07111f" stop-opacity="0.9"/><stop offset="1" stop-color="#07111f" stop-opacity="0"/></linearGradient>
        <linearGradient id="bottom" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#07111f" stop-opacity="0"/><stop offset="1" stop-color="#07111f" stop-opacity="0.9"/></linearGradient>
      </defs>
      <rect width="${width}" height="${Math.round(height * 0.55)}" fill="url(#top)" />
      <rect y="${Math.round(height * 0.57)}" width="${width}" height="${Math.round(height * 0.43)}" fill="url(#bottom)" />
      <rect x="${margin}" y="${Math.round(height * 0.085)}" width="${Math.round(width * 0.11)}" height="${Math.max(4, Math.round(width * 0.007))}" rx="2" fill="${ACCENT}" />
      ${ctaRender ? `<rect x="${margin}" y="${pillY}" width="${pillWidth}" height="${pillHeight}" rx="${Math.round(pillHeight * 0.28)}" fill="${ACCENT}" />` : ''}
    </svg>`);
    const layers = [{ input: photo, top: 0, left: 0 }, { input: decoration, top: 0, left: 0 }];
    if (headlineRender) layers.push({ input: headlineRender.data, top: headlineY, left: margin });
    if (ctaRender) layers.push({
      input: ctaRender.data,
      top: Math.round(pillY + (pillHeight - ctaRender.info.height) / 2),
      left: Math.round(margin + (pillWidth - ctaRender.info.width) / 2),
    });
    const composed = await sharp({ create: { width, height, channels: 4, background: '#07111f' } })
      .composite(layers).png().toBuffer();
    return `data:image/png;base64,${composed.toString('base64')}`;
  } catch (error) {
    console.error('Poster text layout failed, using the image without it:', error?.message || error);
    return imageDataUrl;
  }
}
