import React, { useRef, useState } from 'react';
import {
  Sparkles,
  Image as ImageIcon,
  Download,
  Loader2,
  Calendar,
  Upload,
  X,
  Send,
  Undo2
} from 'lucide-react';
import { cn } from '../lib/utils';
import { motion, AnimatePresence } from 'motion/react';
import { useLanguage } from '../contexts/LanguageContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../hooks/useToast';
import { CreativeAutomationRequest, ScheduleHandoffRequest } from '../types';
import { getLatestBusinessBranding } from '../lib/businessBranding';
import BusinessPublishingContext from './BusinessPublishingContext';
import { deleteGenerationHistory, GenerationHistoryEntry, saveGenerationHistory, useGenerationHistory } from '../lib/generationHistory';
import HistoryPanel from './HistoryPanel';
import PromptBuilder from './PromptBuilder';
import { expandCreativeBrief } from '../lib/creativeBrief';
import { optimizedImageDataUrl } from '../lib/imageUpload';
import { imageEditScopeForPrompt, isAppreciationPoster } from '../../shared/posterIntent.js';

const LOGO_MARGIN_RATIO = 0.045;
const LOGO_WIDTH_RATIO = 0.12;

// Vercel gives api/ai.js up to 180s for slower image providers. Keep the browser
// deadline slightly longer so the function can return its real result/error,
// while still preventing a stalled connection from leaving the UI loading forever.
const IMAGE_GENERATE_TIMEOUT_MS = 190000;
const MAX_POSTER_PHOTOS = 4;
const fetchImageGenerate = (body: unknown) => {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), IMAGE_GENERATE_TIMEOUT_MS);
  return fetch('/api/ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: controller.signal,
  }).finally(() => window.clearTimeout(timeoutId));
};

const applyLogoWatermark = (baseDataUrl: string, logoDataUrl: string): Promise<string> => {
  if (!logoDataUrl) return Promise.resolve(baseDataUrl);
  return new Promise((resolve) => {
    const base = new Image();
    base.onload = () => {
      const logo = new Image();
      logo.onload = () => {
        // ctx.drawImage/canvas.toDataURL can throw (a tainted canvas from a
        // cross-origin/CORS-disallowed image source) -- that throw happens inside
        // this onload callback, not the Promise executor's synchronous body, so it
        // is never caught by the Promise machinery. Without this try/catch the
        // promise would just hang forever instead of resolving/rejecting, leaving
        // the caller's `await` -- and the whole generation UI -- stuck indefinitely.
        try {
          const canvas = document.createElement('canvas');
          canvas.width = base.width;
          canvas.height = base.height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(baseDataUrl);
            return;
          }
          ctx.drawImage(base, 0, 0);
          const margin = Math.round(base.width * LOGO_MARGIN_RATIO);
          const badgeSize = Math.round(base.width * (LOGO_WIDTH_RATIO + 0.025));
          const logoMaxSize = Math.round(base.width * LOGO_WIDTH_RATIO);
          const scale = Math.min(logoMaxSize / logo.width, logoMaxSize / logo.height);
          const logoWidth = logo.width * scale;
          const logoHeight = logo.height * scale;
          const badgeX = base.width - margin - badgeSize;
          const radius = Math.round(badgeSize * 0.18);
          ctx.save();
          ctx.shadowColor = 'rgba(5, 15, 30, 0.25)';
          ctx.shadowBlur = Math.round(base.width * 0.018);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
          ctx.beginPath();
          ctx.roundRect(badgeX, margin, badgeSize, badgeSize, radius);
          ctx.fill();
          ctx.restore();
          ctx.drawImage(logo, badgeX + (badgeSize - logoWidth) / 2, margin + (badgeSize - logoHeight) / 2, logoWidth, logoHeight);
          resolve(canvas.toDataURL('image/png'));
        } catch (error) {
          console.error('Logo watermark failed, using the unwatermarked image:', error);
          resolve(baseDataUrl);
        }
      };
      logo.onerror = () => resolve(baseDataUrl);
      logo.src = logoDataUrl;
    };
    base.onerror = () => resolve(baseDataUrl);
    base.src = baseDataUrl;
  });
};

// AI image models cannot reliably render Khmer script at all (see
// NO_FOREIGN_TEXT_CONSTRAINT in api/ai.js -- confirmed live, it defaults to
// Thai/Chinese/garbled text every time). The only way to get real, correct
// Khmer headline/CTA text on a poster is to never ask the AI to render it
// and draw it ourselves afterward with an actual Khmer font -- "Kantumruy
// Pro" is already loaded app-wide (src/index.css) for the UI itself.
const POSTER_TEXT_FONT_FAMILY = '"Kantumruy Pro Poster", sans-serif';
const HEADLINE_FONT_SIZE_RATIO = 0.06;
const CTA_FONT_SIZE_RATIO = 0.031;
const TEXT_MARGIN_RATIO = 0.055;
const LINE_HEIGHT_RATIO = 1.28;
const CTA_ACCENT_COLOR = '#f97316';
const POSTER_BACKGROUND = '#102235';
type PosterLayout = 'classic' | 'campaign' | 'fresh' | 'editorial';
const POSTER_LAYOUTS: { id: PosterLayout; label: string; labelKm: string; colors: string }[] = [
  { id: 'campaign', label: 'Bold campaign', labelKm: 'ផ្សាយពាណិជ្ជកម្មដិត', colors: 'from-[#164e78] via-[#113558] to-[#ff7a22]' },
  { id: 'fresh', label: 'Fresh product', labelKm: 'ផលិតផលស្រស់', colors: 'from-[#dbf4df] via-[#43ae70] to-[#0e6845]' },
  { id: 'editorial', label: 'Editorial split', labelKm: 'បែងចែកទំនើប', colors: 'from-[#b71b25] via-[#ef7045] to-[#241429]' },
  { id: 'classic', label: 'Classic frame', labelKm: 'ស៊ុមដើម', colors: 'from-[#102235] via-[#203951] to-[#f97316]' },
];
const posterFontFamily = (text: string) => /[\u1780-\u17ff]/u.test(text)
  ? POSTER_TEXT_FONT_FAMILY
  : '"Inter", sans-serif';

const wrapCanvasText = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] => {
  if (/[\u1780-\u17ff]/u.test(text) && typeof Intl.Segmenter !== 'undefined') {
    const segments = Array.from(new Intl.Segmenter('km', { granularity: 'word' }).segment(text), ({ segment }) => segment);
    const lines: string[] = [];
    let current = '';
    for (const segment of segments) {
      const candidate = current + segment;
      if (current && ctx.measureText(candidate).width > maxWidth) {
        lines.push(current.trim());
        current = segment.trimStart();
      } else {
        current = candidate;
      }
    }
    if (current.trim()) lines.push(current.trim());
    return lines;
  }
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
};

const drawDesignedPoster = (ctx: CanvasRenderingContext2D, photo: HTMLImageElement, headline: string, cta: string, layout: Exclude<PosterLayout, 'classic'>, preservePhoto = false) => {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  const margin = Math.round(w * 0.055);
  const drawPhoto = (x: number, y: number, width: number, height: number, radius = 0) => {
    if (preservePhoto) {
      // A flat fill color behind a contained (letterboxed) photo always reads
      // as "a photo with bars", because it never relates to what's actually in
      // the photo. A heavily blurred, darkened cover-crop of the same photo
      // fills the same margin with the photo's own colors instead, which is
      // why "blurred photo backdrop" is the standard treatment for this exact
      // problem (Instagram Stories, Apple Music now-playing, etc.).
      ctx.save();
      ctx.beginPath();
      if (radius) ctx.roundRect(x, y, width, height, radius); else ctx.rect(x, y, width, height);
      ctx.clip();
      const coverScale = Math.max(width / photo.width, height / photo.height) * 1.15;
      const coverWidth = photo.width * coverScale;
      const coverHeight = photo.height * coverScale;
      try { ctx.filter = 'blur(40px) brightness(0.6) saturate(1.15)'; } catch { /* unsupported in this browser -- draw unblurred below */ }
      ctx.drawImage(photo, x + (width - coverWidth) / 2, y + (height - coverHeight) / 2, coverWidth, coverHeight);
      ctx.filter = 'none';
      const vignette = ctx.createLinearGradient(x, y, x, y + height);
      vignette.addColorStop(0, 'rgba(5, 10, 20, 0.3)');
      vignette.addColorStop(0.5, 'rgba(5, 10, 20, 0.08)');
      vignette.addColorStop(1, 'rgba(5, 10, 20, 0.3)');
      ctx.fillStyle = vignette;
      ctx.fillRect(x, y, width, height);
      const scale = Math.min(width / photo.width, height / photo.height);
      ctx.drawImage(photo, x + (width - photo.width * scale) / 2, y + (height - photo.height * scale) / 2, photo.width * scale, photo.height * scale);
      ctx.restore();
      return;
    }
    const scale = Math.max(width / photo.width, height / photo.height);
    const sourceWidth = width / scale;
    const sourceHeight = height / scale;
    ctx.save();
    if (radius) {
      ctx.beginPath();
      ctx.roundRect(x, y, width, height, radius);
      ctx.clip();
    }
    ctx.drawImage(photo, (photo.width - sourceWidth) / 2, (photo.height - sourceHeight) / 2,
      sourceWidth, sourceHeight, x, y, width, height);
    ctx.restore();
  };
  const headlineBox = layout === 'editorial'
    ? { x: margin, y: Math.round(h * 0.16), width: w * 0.32, height: h * 0.53, color: '#ffffff' }
    : { x: margin, y: Math.round(h * 0.065), width: w * 0.74, height: h * 0.22, color: layout === 'fresh' ? '#164c35' : '#ffffff' };
  if (layout === 'campaign') {
    drawPhoto(0, 0, w, h);
    const topShade = ctx.createLinearGradient(0, 0, 0, h * 0.52);
    topShade.addColorStop(0, 'rgba(5, 26, 45, 0.94)');
    topShade.addColorStop(1, 'rgba(5, 26, 45, 0)');
    ctx.fillStyle = topShade;
    ctx.fillRect(0, 0, w, h * 0.52);
    // Warms into the accent color instead of staying a flat dark fade, so the
    // bottom panel reads as one deliberate color move with the accent bar
    // below rather than a generic dark vignette -- the specific "same flat
    // template every time" feedback this layout got.
    const bottomShade = ctx.createLinearGradient(0, h * 0.68, 0, h);
    bottomShade.addColorStop(0, 'rgba(5, 26, 45, 0)');
    bottomShade.addColorStop(0.65, 'rgba(5, 26, 45, 0.82)');
    bottomShade.addColorStop(1, 'rgba(70, 28, 8, 0.88)');
    ctx.fillStyle = bottomShade;
    ctx.fillRect(0, h * 0.68, w, h * 0.32);
    // A soft diagonal light sweep across the upper-right corner -- the one
    // deliberate "shine" accent a premium ad key-visual usually has, kept
    // subtle enough to never compete with the photo or headline.
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const sweep = ctx.createLinearGradient(w * 0.55, 0, w, h * 0.42);
    sweep.addColorStop(0, 'rgba(255, 255, 255, 0)');
    sweep.addColorStop(0.5, 'rgba(255, 214, 170, 0.16)');
    sweep.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = sweep;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  } else if (layout === 'fresh') {
    ctx.fillStyle = '#e6f3e8';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#16965d';
    ctx.fillRect(0, 0, w, Math.round(h * 0.018));
    drawPhoto(margin, Math.round(h * 0.30), w - margin * 2, Math.round(h * 0.57), Math.round(w * 0.032));
  } else {
    ctx.fillStyle = '#aa1425';
    ctx.fillRect(0, 0, w, h);
    drawPhoto(Math.round(w * 0.42), 0, Math.round(w * 0.58), h);
    ctx.fillStyle = '#f76d3b';
    ctx.fillRect(Math.round(w * 0.40), 0, Math.round(w * 0.018), h);
  }
  ctx.save();
  if (layout === 'campaign') {
    ctx.shadowColor = 'rgba(255, 121, 44, 0.85)';
    ctx.shadowBlur = Math.round(w * 0.012);
  }
  ctx.fillStyle = layout === 'fresh' ? '#16965d' : '#ff792c';
  ctx.fillRect(headlineBox.x, headlineBox.y - Math.round(w * 0.022), Math.round(w * 0.10), Math.max(4, Math.round(w * 0.007)));
  ctx.restore();
  if (headline.trim()) {
    let fontSize = Math.round(w * (layout === 'editorial' ? 0.056 : 0.071));
    let lines: string[] = [];
    for (; fontSize >= Math.round(w * 0.029); fontSize -= 2) {
      ctx.font = `800 ${fontSize}px ${posterFontFamily(headline)}`;
      lines = wrapCanvasText(ctx, headline.trim(), headlineBox.width);
      if (lines.length * fontSize * 1.17 <= headlineBox.height) break;
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = headlineBox.color;
    lines.forEach((line, index) => ctx.fillText(line, headlineBox.x, headlineBox.y + index * fontSize * 1.17, headlineBox.width));
  }
  if (cta.trim()) {
    const size = Math.max(16, Math.round(w * (layout === 'editorial' ? 0.026 : 0.033)));
    const padX = Math.round(w * 0.035);
    const padY = Math.round(w * 0.02);
    ctx.font = `700 ${size}px ${posterFontFamily(cta)}`;
    const width = Math.min(ctx.measureText(cta.trim()).width + padX * 2, layout === 'editorial' ? w * 0.32 : w * 0.72);
    const height = size * 1.3 + padY * 2;
    const x = margin;
    const y = h - margin - height;
    ctx.save();
    if (layout === 'campaign') {
      ctx.shadowColor = 'rgba(255, 118, 40, 0.55)';
      ctx.shadowBlur = Math.round(w * 0.02);
      ctx.shadowOffsetY = Math.round(w * 0.006);
    }
    ctx.fillStyle = layout === 'fresh' ? '#127344' : '#ff7628';
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, height / 2);
    ctx.fill();
    ctx.restore();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(cta.trim(), x + width / 2, y + height / 2, width - padX);
  }
};

const overlayPosterText = async (baseDataUrl: string, headline: string, body: string, cta: string, layout: PosterLayout = 'classic', preservePhoto = false): Promise<string> => {
  const headlineText = headline.trim();
  const bodyText = body.trim();
  const ctaText = cta.trim();
  if (!headlineText && !bodyText && !ctaText) return baseDataUrl;

  try {
    if (typeof document !== 'undefined' && (document as any).fonts?.load) {
      await Promise.all([
        (document as any).fonts.load(`700 48px ${POSTER_TEXT_FONT_FAMILY}`),
        (document as any).fonts.load(`700 24px ${POSTER_TEXT_FONT_FAMILY}`),
        (document as any).fonts.load('700 48px "Inter"'),
      ]);
    }
  } catch {
    // Font Loading API not available/failed -- proceed anyway, the browser
    // falls back to its default font rather than failing the whole overlay.
  }

  return new Promise((resolve) => {
    const base = new Image();
    base.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = bodyText ? 1200 : base.width;
        canvas.height = bodyText ? 1600 : base.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(baseDataUrl);
          return;
        }
        if (bodyText) {
          const w = canvas.width;
          const h = canvas.height;
          const margin = Math.round(w * 0.055);
          ctx.font = `500 ${Math.round(w * 0.033)}px ${posterFontFamily(bodyText)}`;
          const estimatedBodyLines = wrapCanvasText(ctx, bodyText, w - margin * 2).length;
          const messageHeight = Math.max(520, Math.min(850,
            estimatedBodyLines * Math.round(w * 0.05) + (ctaText ? 120 : 45) + margin * 2));
          const photoHeight = h - messageHeight;
          const theme = layout === 'fresh'
            ? { top: '#eef9ef', bottom: '#d8f1e7', accent: '#128a60', headline: '#103d32', body: '#27574b' }
            : layout === 'editorial'
              ? { top: '#f0f8ff', bottom: '#cce7f5', accent: '#0874b9', headline: '#103a5b', body: '#26536e' }
              : layout === 'classic'
                ? { top: '#102235', bottom: '#193b52', accent: '#f97316', headline: '#ffffff', body: '#e2edf5' }
                : { top: '#0c1930', bottom: '#1b344e', accent: '#f3b15f', headline: '#ffffff', body: '#e2edf5' };
          const messageBackground = ctx.createLinearGradient(0, photoHeight, w, h);
          messageBackground.addColorStop(0, theme.top);
          messageBackground.addColorStop(1, theme.bottom);
          ctx.fillStyle = messageBackground;
          ctx.fillRect(0, 0, w, h);
          ctx.save();
          ctx.globalAlpha = 0.08;
          ctx.fillStyle = theme.accent;
          ctx.beginPath();
          ctx.arc(w * 1.02, h * 0.98, w * 0.4, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
          if (preservePhoto) {
            // Same blurred-photo-backdrop treatment as the other contained-photo
            // spots below: fills the letterboxed margin with the photo's own
            // colors instead of a flat theme color that can clash with it.
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, 0, w, photoHeight);
            ctx.clip();
            const coverScale = Math.max(w / base.width, photoHeight / base.height) * 1.15;
            const coverWidth = base.width * coverScale;
            const coverHeight = base.height * coverScale;
            try { ctx.filter = 'blur(40px) brightness(0.6) saturate(1.15)'; } catch { /* unsupported -- draw unblurred below */ }
            ctx.drawImage(base, (w - coverWidth) / 2, (photoHeight - coverHeight) / 2, coverWidth, coverHeight);
            ctx.filter = 'none';
            const vignette = ctx.createLinearGradient(0, 0, 0, photoHeight);
            vignette.addColorStop(0, 'rgba(5, 10, 20, 0.3)');
            vignette.addColorStop(0.5, 'rgba(5, 10, 20, 0.08)');
            vignette.addColorStop(1, 'rgba(5, 10, 20, 0.3)');
            ctx.fillStyle = vignette;
            ctx.fillRect(0, 0, w, photoHeight);
            ctx.restore();
            const scale = Math.min(w / base.width, photoHeight / base.height);
            ctx.drawImage(base, (w - base.width * scale) / 2, (photoHeight - base.height * scale) / 2,
              base.width * scale, base.height * scale);
          } else {
            const photoScale = Math.max(w / base.width, photoHeight / base.height);
            const photoWidth = w / photoScale;
            const sourceHeight = photoHeight / photoScale;
            ctx.drawImage(base, (base.width - photoWidth) / 2, (base.height - sourceHeight) / 2,
              photoWidth, sourceHeight, 0, 0, w, photoHeight);
          }
          if (headlineText) {
            const shade = ctx.createLinearGradient(0, 0, 0, photoHeight * 0.46);
            shade.addColorStop(0, 'rgba(5, 18, 31, 0.78)');
            shade.addColorStop(1, 'rgba(5, 18, 31, 0)');
            ctx.fillStyle = shade;
            ctx.fillRect(0, 0, w, photoHeight * 0.46);
            let size = Math.round(w * 0.061);
            let lines: string[] = [];
            for (; size >= Math.round(w * 0.035); size -= 2) {
              ctx.font = `800 ${size}px ${posterFontFamily(headlineText)}`;
              lines = wrapCanvasText(ctx, headlineText, w * 0.74);
              if (lines.length <= 3 && lines.length * size * 1.23 < photoHeight * 0.34) break;
            }
            ctx.font = `800 ${size}px ${posterFontFamily(headlineText)}`;
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            lines.forEach((line, index) => ctx.fillText(line, margin, margin * 1.2 + index * size * 1.23, w * 0.74));
          }
          ctx.fillStyle = theme.accent;
          ctx.fillRect(0, photoHeight, w, Math.max(5, w * 0.007));
          ctx.fillRect(margin, photoHeight + margin * 0.55, w * 0.1, Math.max(4, w * 0.007));
          const textWidth = w - margin * 2;
          let y = photoHeight + margin * 1.05;
          const ctaRoom = ctaText ? Math.round(w * 0.075) : 0;
          const bodyRoom = h - margin - ctaRoom - y;
          let bodySize = Math.round(w * 0.033);
          let bodyLines: string[] = [];
          for (; bodySize >= Math.round(w * 0.022); bodySize -= 2) {
            ctx.font = `500 ${bodySize}px ${posterFontFamily(bodyText)}`;
            bodyLines = wrapCanvasText(ctx, bodyText, textWidth);
            if (bodyLines.length * bodySize * 1.5 <= bodyRoom) break;
          }
          ctx.font = `500 ${bodySize}px ${posterFontFamily(bodyText)}`;
          ctx.fillStyle = theme.body;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          y += Math.max(0, (bodyRoom - bodyLines.length * bodySize * 1.5) * 0.32);
          bodyLines.forEach((line) => { ctx.fillText(line, margin, y, textWidth); y += bodySize * 1.5; });
          if (ctaText) {
            ctx.font = `700 ${Math.round(w * 0.03)}px ${posterFontFamily(ctaText)}`;
            ctx.fillStyle = theme.accent;
            ctx.fillText(ctaText, margin, h - margin - w * 0.04, textWidth);
          }
          resolve(canvas.toDataURL('image/png'));
          return;
        }
        if (layout !== 'classic') {
          drawDesignedPoster(ctx, base, headlineText, ctaText, layout, preservePhoto);
          resolve(canvas.toDataURL('image/png'));
          return;
        }
        const margin = Math.round(base.width * TEXT_MARGIN_RATIO);
        const maxTextWidth = base.width - margin * 2;
        const photoHeight = Math.round(base.height * (base.height > base.width ? 0.62 : 0.54));
        const photoBottom = margin + photoHeight;
        const photoRadius = Math.round(base.width * 0.025);
        ctx.fillStyle = POSTER_BACKGROUND;
        ctx.fillRect(0, 0, base.width, base.height);
        // The actual photo is a smaller, framed visual. Exact copy lives in
        // the separate dark panel instead of obscuring a face or product.
        const scale = Math.max(maxTextWidth / base.width, photoHeight / base.height);
        const sourceWidth = maxTextWidth / scale;
        const sourceHeight = photoHeight / scale;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(margin, margin, maxTextWidth, photoHeight, photoRadius);
        ctx.clip();
        if (preservePhoto) {
          const containScale = Math.min(maxTextWidth / base.width, photoHeight / base.height);
          ctx.drawImage(base, margin + (maxTextWidth - base.width * containScale) / 2,
            margin + (photoHeight - base.height * containScale) / 2, base.width * containScale, base.height * containScale);
        } else {
          ctx.drawImage(base, (base.width - sourceWidth) / 2, (base.height - sourceHeight) / 2,
            sourceWidth, sourceHeight, margin, margin, maxTextWidth, photoHeight);
        }
        ctx.restore();
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';

        const ctaFontSize = Math.max(14, Math.round(base.width * CTA_FONT_SIZE_RATIO));
        const ctaPaddingX = Math.round(base.width * 0.035);
        const ctaPaddingY = Math.round(base.width * 0.018);
        let ctaPillWidth = 0;
        let ctaPillHeight = 0;
        if (ctaText) {
          ctx.font = `700 ${ctaFontSize}px ${posterFontFamily(ctaText)}`;
          ctaPillWidth = Math.min(ctx.measureText(ctaText).width + ctaPaddingX * 2, maxTextWidth);
          ctaPillHeight = ctaFontSize * LINE_HEIGHT_RATIO + ctaPaddingY * 2;
        }
        const pillY = base.height - margin - ctaPillHeight;
        const headlineTop = photoBottom + Math.round(margin * 1.2);
        const headlineRoom = (ctaText ? pillY - margin * 0.55 : base.height - margin) - headlineTop;
        let headlineFontSize = Math.round(base.width * HEADLINE_FONT_SIZE_RATIO);
        let headlineLineHeight = Math.round(headlineFontSize * LINE_HEIGHT_RATIO);
        let headlineLines: string[] = [];
        if (headlineText) {
          for (let size = headlineFontSize; size >= Math.max(14, Math.round(base.width * 0.032)); size -= 2) {
            ctx.font = `700 ${size}px ${posterFontFamily(headlineText)}`;
            const lines = wrapCanvasText(ctx, headlineText, maxTextWidth * 0.86);
            headlineFontSize = size;
            headlineLineHeight = Math.round(size * LINE_HEIGHT_RATIO);
            headlineLines = lines;
            if (lines.length * headlineLineHeight <= headlineRoom) break;
          }
        }
        ctx.fillStyle = CTA_ACCENT_COLOR;
        ctx.fillRect(margin, photoBottom + Math.round(margin * 0.55),
          Math.round(base.width * 0.095), Math.max(3, Math.round(base.width * 0.006)));

        let y = headlineTop;
        if (headlineLines.length) {
          ctx.font = `700 ${headlineFontSize}px ${posterFontFamily(headlineText)}`;
          ctx.fillStyle = '#ffffff';
          for (const line of headlineLines) {
            ctx.fillText(line, margin, y, maxTextWidth * 0.86);
            y += headlineLineHeight;
          }
        }

        if (ctaText) {
          const pillX = margin;
          const radius = ctaPillHeight / 2;
          ctx.fillStyle = CTA_ACCENT_COLOR;
          ctx.beginPath();
          ctx.moveTo(pillX + radius, pillY);
          ctx.arcTo(pillX + ctaPillWidth, pillY, pillX + ctaPillWidth, pillY + ctaPillHeight, radius);
          ctx.arcTo(pillX + ctaPillWidth, pillY + ctaPillHeight, pillX, pillY + ctaPillHeight, radius);
          ctx.arcTo(pillX, pillY + ctaPillHeight, pillX, pillY, radius);
          ctx.arcTo(pillX, pillY, pillX + ctaPillWidth, pillY, radius);
          ctx.closePath();
          ctx.fill();

          ctx.font = `700 ${ctaFontSize}px ${posterFontFamily(ctaText)}`;
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.fillText(ctaText, pillX + ctaPillWidth / 2,
            pillY + (ctaPillHeight - ctaFontSize * LINE_HEIGHT_RATIO) / 2,
            ctaPillWidth - ctaPaddingX);
        }

        resolve(canvas.toDataURL('image/png'));
      } catch (error) {
        console.error('Poster text overlay failed, using the image without it:', error);
        resolve(baseDataUrl);
      }
    };
    base.onerror = () => resolve(baseDataUrl);
    base.src = baseDataUrl;
  });
};

const composePosterPhotos = async (photos: { dataUrl: string }[], messageLayout = false): Promise<string> => {
  const images = await Promise.all(photos.map((photo) => new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not open a selected poster photo.'));
    image.src = photo.dataUrl;
  })));
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = messageLayout ? 800 : 1600;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Poster composition is unavailable in this browser.');
  const drawCover = (image: HTMLImageElement, x: number, y: number, width: number, height: number) => {
    const scale = Math.max(width / image.width, height / image.height);
    const sourceWidth = width / scale;
    const sourceHeight = height / scale;
    context.drawImage(image, (image.width - sourceWidth) / 2, (image.height - sourceHeight) / 2,
      sourceWidth, sourceHeight, x, y, width, height);
  };
  // A single uploaded photo IS the poster -- cropping it to fit a fixed 3:4 (or
  // message-layout) canvas like the multi-photo collage slots do can slice off
  // the product or a face whenever its aspect ratio differs. Show the full
  // photo uncropped instead. A flat gradient behind it still reads as "a photo
  // with bars" because it never relates to what's actually in the photo --
  // a heavily blurred, darkened cover-crop of the same photo fills that margin
  // with the photo's own colors instead (the same technique Instagram Stories
  // and Apple Music's now-playing screen use for this exact problem).
  const drawContainWithBackdrop = (image: HTMLImageElement, x: number, y: number, width: number, height: number) => {
    context.save();
    context.beginPath();
    context.rect(x, y, width, height);
    context.clip();
    const coverScale = Math.max(width / image.width, height / image.height) * 1.15;
    const coverWidth = image.width * coverScale;
    const coverHeight = image.height * coverScale;
    try { context.filter = 'blur(40px) brightness(0.6) saturate(1.15)'; } catch { /* unsupported in this browser -- draw unblurred below */ }
    context.drawImage(image, x + (width - coverWidth) / 2, y + (height - coverHeight) / 2, coverWidth, coverHeight);
    context.filter = 'none';
    const vignette = context.createLinearGradient(x, y, x, y + height);
    vignette.addColorStop(0, 'rgba(5, 10, 20, 0.3)');
    vignette.addColorStop(0.5, 'rgba(5, 10, 20, 0.08)');
    vignette.addColorStop(1, 'rgba(5, 10, 20, 0.3)');
    context.fillStyle = vignette;
    context.fillRect(x, y, width, height);
    context.restore();
    const scale = Math.min(width / image.width, height / image.height);
    const drawWidth = image.width * scale;
    const drawHeight = image.height * scale;
    context.drawImage(image, x + (width - drawWidth) / 2, y + (height - drawHeight) / 2, drawWidth, drawHeight);
  };
  if (messageLayout) {
    if (images.length === 1) {
      drawContainWithBackdrop(images[0], 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.92);
    }
    drawCover(images[0], 0, 0, canvas.width, canvas.height);
    const shade = context.createLinearGradient(0, 340, 0, 800);
    shade.addColorStop(0, 'rgba(7, 20, 38, 0)');
    shade.addColorStop(1, 'rgba(7, 20, 38, 0.6)');
    context.fillStyle = shade;
    context.fillRect(0, 340, 1200, 460);
    const others = images.slice(1);
    const centers = others.length === 1 ? [965] : others.length === 2 ? [800, 1040] : [250, 600, 950];
    const radius = others.length === 3 ? 135 : 145;
    others.forEach((image, index) => {
      const x = centers[index];
      const y = 615;
      context.save();
      context.shadowColor = 'rgba(4, 14, 30, 0.45)';
      context.shadowBlur = 28;
      context.fillStyle = '#ffffff';
      context.beginPath();
      context.arc(x, y, radius + 8, 0, Math.PI * 2);
      context.fill();
      context.restore();
      context.save();
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
      context.clip();
      drawCover(image, x - radius, y - radius, radius * 2, radius * 2);
      context.restore();
    });
    return canvas.toDataURL('image/jpeg', 0.92);
  }
  if (images.length === 1) {
    drawContainWithBackdrop(images[0], 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.92);
  }
  const slots = images.length === 2 ? [[0, 0, 1200, 794], [0, 806, 1200, 794]]
    : images.length === 3 ? [[0, 0, 1200, 794], [0, 806, 594, 794], [606, 806, 594, 794]]
      : [[0, 0, 594, 794], [606, 0, 594, 794], [0, 806, 594, 794], [606, 806, 594, 794]];
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  images.forEach((image, index) => {
    const [x, y, width, height] = slots[index];
    const scale = Math.max(width / image.width, height / image.height);
    const sourceWidth = width / scale;
    const sourceHeight = height / scale;
    context.drawImage(image, (image.width - sourceWidth) / 2, (image.height - sourceHeight) / 2,
      sourceWidth, sourceHeight, x, y, width, height);
  });
  return canvas.toDataURL('image/jpeg', 0.92);
};

type ToolType = 'poster' | 'visual';
type VisualStyle = 'product-photo' | 'documentary' | 'promotional' | 'inspirational' | 'educational' | 'studio' | 'keyvisual' | 'render3d' | 'illustration' | 'futuristic';
const VISUAL_STYLES: { id: VisualStyle; label: string; direction: string; look: string }[] = [
  { id: 'product-photo', label: 'Photorealistic product photo', direction: 'A true-to-life commercial product photograph with authentic materials, natural shadows, and premium camera quality.', look: 'photo' },
  { id: 'documentary', label: 'Cinematic documentary', direction: 'An authentic documentary photograph with real people and places, natural light, candid action, and cinematic composition.', look: 'photo' },
  { id: 'promotional', label: 'Professional promotional', direction: 'A polished promotional photograph with a clear subject, elegant composition, balanced lighting, and credible brand context.', look: 'photo' },
  { id: 'inspirational', label: 'Inspirational storytelling', direction: 'An emotionally engaging real-world moment with meaningful human action, warm natural light, and a hopeful visual arc.', look: 'photo' },
  { id: 'educational', label: 'Educational', direction: 'A clear realistic photograph that visually explains one process, lesson, or practical idea through relevant objects and actions.', look: 'photo' },
  { id: 'studio', label: 'Premium studio product', direction: 'A clean premium studio product photograph with crisp lighting, true materials, and a large recognizable hero item.', look: 'studio' },
  { id: 'keyvisual', label: 'Cinematic campaign', direction: 'A striking cinematic campaign with an unmistakable hero subject, rich depth, and carefully shaped light.', look: 'keyvisual' },
  { id: 'render3d', label: 'Polished 3D cartoon', direction: 'A polished 3D cartoon illustration with coherent forms, appealing color, and one strong focal subject.', look: 'render3d' },
  { id: 'illustration', label: 'Modern flat illustration', direction: 'A clean flat vector illustration with confident shapes, restrained color, and clear composition.', look: 'illustration' },
  { id: 'futuristic', label: 'Futuristic tech', direction: 'A high-end futuristic campaign with credible technology, cinematic lighting, and a clear subject.', look: 'futuristic' },
];

const imageLookForStyle = (style: string) => ({
  'Cinematic key visual': 'keyvisual',
  'Futuristic tech': 'futuristic',
  'Pop model studio': 'popmodel',
  '3D cartoon': 'render3d',
  'Flat illustration': 'illustration',
  Cyberpunk: 'futuristic',
}[style] || 'photo');

interface PosterDetails {
  brand: string;
  headline: string;
  body: string;
  cta: string;
  style: string;
}

interface PosterGenerationOptions {
  prompt?: string;
  details?: Partial<PosterDetails>;
  aspectRatio?: string;
  look?: string;
  useUploadedPhoto?: boolean;
  refreshCopy?: boolean;
  writeCopy?: boolean;
}

interface PosterGenProps {
  automationRequest?: CreativeAutomationRequest | null;
  onAutomationConsumed?: (requestId: string) => void;
  onScheduleHandoff?: (request: ScheduleHandoffRequest) => void;
}

const PosterGen: React.FC<PosterGenProps> = ({ automationRequest, onAutomationConsumed, onScheduleHandoff }) => {
  const { t, language } = useLanguage();
  const { user, isDemoMode } = useAuth();
  const { notify, ToastHost } = useToast();
  const [activeTool, setActiveTool] = useState<ToolType>('poster');
  const [posterPrompt, setPosterPrompt] = useState('');
  const [visualPrompt, setVisualPrompt] = useState('');
  const [posterPromptFromBuilder, setPosterPromptFromBuilder] = useState(false);
  const [visualPromptFromBuilder, setVisualPromptFromBuilder] = useState(false);
  const [posterPromptLook, setPosterPromptLook] = useState('photo');
  const [visualPromptLook, setVisualPromptLook] = useState('photo');
  const [posterLayout, setPosterLayout] = useState<PosterLayout>('campaign');
  const [visualStyle, setVisualStyle] = useState<VisualStyle>('product-photo');
  const [visualAspectRatio, setVisualAspectRatio] = useState<'1:1' | '9:16' | '16:9'>('1:1');
  const [posterDetails, setPosterDetails] = useState({
    brand: '',
    headline: '',
    body: '',
    cta: '',
    style: 'Modern'
  });
  const [loading, setLoading] = useState(false);
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [isPostingTikTok, setIsPostingTikTok] = useState(false);
  const [tiktokUser, setTiktokUser] = useState<any>(null);
  const [tiktokPhotoMode, setTiktokPhotoMode] = useState<'loading' | 'inbox' | 'direct'>('loading');
  const [tiktokCreator, setTiktokCreator] = useState<{ creator_nickname?: string; creator_username?: string; privacy_level_options: string[]; comment_disabled?: boolean } | null>(null);
  const [tiktokCreatorError, setTiktokCreatorError] = useState('');
  const [tiktokPrivacy, setTiktokPrivacy] = useState('');
  const [tiktokAllowComment, setTiktokAllowComment] = useState(false);
  const [tiktokCommercial, setTiktokCommercial] = useState(false);
  const [tiktokOwnBrand, setTiktokOwnBrand] = useState(false);
  const [tiktokBrandedContent, setTiktokBrandedContent] = useState(false);
  const [tiktokConsent, setTiktokConsent] = useState(false);
  const [generatedImage, setGeneratedImage] = useState<string | null>(null);
  const [generatedTool, setGeneratedTool] = useState<ToolType>('poster');
  const [editableBaseImage, setEditableBaseImage] = useState<string | null>(null);
  const [editPrompt, setEditPrompt] = useState('');
  const [editRequests, setEditRequests] = useState<string[]>([]);
  const [previousImages, setPreviousImages] = useState<{ image: string; base: string | null }[]>([]);
  const [isRefining, setIsRefining] = useState(false);
  const [posterPhotos, setPosterPhotos] = useState<{ dataUrl: string; name: string }[]>([]);
  const [visualReference, setVisualReference] = useState<{ dataUrl: string; name: string } | null>(null);
  const [posterTextPrompt, setPosterTextPrompt] = useState('');
  const [isWritingPosterCopy, setIsWritingPosterCopy] = useState(false);
  const lastWrittenPosterPromptRef = useRef('');
  const [isReadingPosterPhoto, setIsReadingPosterPhoto] = useState(false);
  const posterPhotoInputRef = useRef<HTMLInputElement>(null);
  const [needsApiKey, setNeedsApiKey] = useState(false);
  const [automationNotice, setAutomationNotice] = useState<string | null>(null);
  const [isGeneratingScheduleCaption, setIsGeneratingScheduleCaption] = useState(false);
  const handledAutomationRef = React.useRef<string | null>(null);
  const profileVersionRef = useRef(0);

  React.useEffect(() => {
    const clearPreviousProfileImage = () => {
      profileVersionRef.current += 1;
      setGeneratedImage(null);
      setEditableBaseImage(null);
      setEditRequests([]);
      setPreviousImages([]);
      setPosterPhotos([]);
      setVisualReference(null);
      setLoading(false);
      setIsRefining(false);
    };
    window.addEventListener('business-profile-updated', clearPreviousProfileImage);
    return () => window.removeEventListener('business-profile-updated', clearPreviousProfileImage);
  }, []);

  const imageHistory = useGenerationHistory(user, isDemoMode, 'image');
  const persistImageHistory = async (imageDataUrl: string, title: string, payload: Record<string, unknown>) => {
    try {
      const uploadResponse = await fetchImageGenerate({ action: 'uploadMedia', mediaDataUrl: imageDataUrl, mediaType: 'photo' });
      const uploadData = await uploadResponse.json();
      if (!uploadResponse.ok || !uploadData.mediaUrl) return;
      await saveGenerationHistory({
        user, isDemoMode, type: 'image',
        title: title.slice(0, 200),
        mediaUrl: uploadData.mediaUrl,
        mediaType: 'photo',
        payload,
      });
    } catch (historyError) {
      console.error('Failed to save image history:', historyError);
    }
  };
  // Merges in only the string fields an older/incomplete saved entry actually
  // has, keeping the current defaults for anything missing -- an entry saved
  // by an earlier version of this schema shouldn't be able to leave e.g.
  // posterDetails.headline undefined, which would throw on the next generate
  // (posterDetails.headline.trim()) and silently break restoring that entry.
  const restoreImageHistory = (entry: GenerationHistoryEntry) => {
    const payload = (entry.payload || {}) as Record<string, unknown>;
    setGeneratedTool(payload.tool === 'poster' ? 'poster' : 'visual');
    setEditableBaseImage(null);
    setEditRequests([]);
    setPreviousImages([]);
    setEditPrompt('');
    if (payload.tool === 'poster') {
      setActiveTool('poster');
      setPosterPhotos([]);
      if (typeof payload.posterPrompt === 'string') setPosterPrompt(payload.posterPrompt);
      if (typeof payload.posterTextPrompt === 'string') setPosterTextPrompt(payload.posterTextPrompt);
      setPosterPromptFromBuilder(false);
      setPosterPromptLook('photo');
      if (POSTER_LAYOUTS.some((layout) => layout.id === payload.posterLayout)) setPosterLayout(payload.posterLayout as PosterLayout);
      const details = (payload.posterDetails && typeof payload.posterDetails === 'object')
        ? payload.posterDetails as Record<string, unknown>
        : {};
      setPosterDetails((prev) => ({
        brand: typeof details.brand === 'string' ? details.brand : prev.brand,
        headline: typeof details.headline === 'string' ? details.headline : prev.headline,
        body: typeof details.body === 'string' ? details.body : prev.body,
        cta: typeof details.cta === 'string' ? details.cta : prev.cta,
        style: typeof details.style === 'string' ? details.style : prev.style,
      }));
    } else {
      setActiveTool('visual');
      if (typeof payload.visualPrompt === 'string') setVisualPrompt(payload.visualPrompt);
      setVisualPromptFromBuilder(false);
      setVisualPromptLook('photo');
      if (VISUAL_STYLES.some((style) => style.id === payload.visualStyle)) setVisualStyle(payload.visualStyle as VisualStyle);
      if (payload.visualAspectRatio === '1:1' || payload.visualAspectRatio === '9:16' || payload.visualAspectRatio === '16:9') {
        setVisualAspectRatio(payload.visualAspectRatio);
      }
    }
    if (entry.mediaUrl) setGeneratedImage(entry.mediaUrl);
  };
  const deleteImageHistory = (id: string) => { void deleteGenerationHistory({ user, isDemoMode, type: 'image', id }); };

  const handlePosterPhotosSelected = async (files: File[]) => {
    if (!files.length) return;
    if (files.some((file) => !file.type.startsWith('image/'))) {
      notify(language === 'km' ? 'សូមជ្រើសឯកសាររូបភាព។' : 'Please choose an image file.', 'error');
      return;
    }
    const available = MAX_POSTER_PHOTOS - posterPhotos.length;
    if (available <= 0) return;
    setIsReadingPosterPhoto(true);
    try {
      const selected = await Promise.all(files.slice(0, available).map(async (file) => ({
        dataUrl: await optimizedImageDataUrl(file, { maxDimension: 1600, outputType: 'image/jpeg', quality: 0.9 }),
        name: file.name,
      })));
      setPosterPhotos((current) => [...current, ...selected].slice(0, MAX_POSTER_PHOTOS));
      lastWrittenPosterPromptRef.current = '';
    } catch {
      notify(language === 'km' ? 'មិនអាចបើករូបភាពនេះបានទេ។ សូមជ្រើសរូបផ្សេង។' : 'Could not open this image. Please choose another.', 'error');
    } finally {
      setIsReadingPosterPhoto(false);
    }
  };

  // PosterGen stays mounted for the app's entire lifetime once it's first
  // rendered (see App.tsx -- it's kept alive via CSS visibility across tab
  // switches so a background generation never gets silently killed by an
  // unmount). A logo loaded once into a ref/state at mount time would then go
  // stale for the rest of the session the moment the user saves a *new* logo
  // in Business Profile afterward -- every later generation, including ones
  // fired straight from AI Agent auto-create, would keep watermarking with
  // the old (often empty) value with no way to notice the profile changed.
  // Fetching fresh right before each watermark call instead guarantees it's
  // always the logo actually saved *now*, at the small, one-time cost of a
  // Firestore read that's negligible next to the multi-second AI image call
  // it follows.
  React.useEffect(() => {
    let cancelled = false;
    let requestId = 0;
    const loadBrand = () => {
      const currentRequest = ++requestId;
      void getLatestBusinessBranding(user, isDemoMode).then((branding) => {
        if (cancelled || currentRequest !== requestId) return;
        setPosterDetails((current) => ({ ...current, brand: branding.businessName }));
      });
    };
    loadBrand();
    window.addEventListener('business-profile-updated', loadBrand);
    return () => { cancelled = true; window.removeEventListener('business-profile-updated', loadBrand); };
  }, [user, isDemoMode]);

  React.useEffect(() => {
    let cancelled = false;
    setTiktokUser(null);
    const refreshTikTokUser = async () => {
      if (!user) return;
      try {
        const idToken = await user.getIdToken();
        const response = await fetch('/api/tiktok/me', { headers: { Authorization: `Bearer ${idToken}` } });
        const data = await response.json();
        if (!cancelled) setTiktokUser(response.ok && !data.error ? data : null);
      } catch (error) {
        if (!cancelled) setTiktokUser(null);
      }
    };
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === 'TIKTOK_AUTH_SUCCESS') {
        setIsAuthenticating(false);
        void refreshTikTokUser();
      }
    };
    window.addEventListener('message', handleMessage);
    void refreshTikTokUser();

    return () => { cancelled = true; window.removeEventListener('message', handleMessage); };
  }, [user?.uid]);

  React.useEffect(() => {
    if (!tiktokUser || !user) return;
    let cancelled = false;
    setTiktokPhotoMode('loading');
    setTiktokCreator(null);
    setTiktokCreatorError('');
    void (async () => {
      try {
        const modeResponse = await fetch('/api/tiktok/publish-photo');
        if (!modeResponse.ok) throw new Error('Could not load TikTok photo publishing settings.');
        const mode = (await modeResponse.json()).mode === 'direct' ? 'direct' : 'inbox';
        if (cancelled) return;
        setTiktokPhotoMode(mode);
      } catch (error: any) {
        if (!cancelled) {
          setTiktokPhotoMode('inbox');
          setTiktokCreatorError(error?.message || 'Could not load TikTok photo settings.');
        }
      }
    })();
    return () => { cancelled = true; };
  }, [tiktokUser?.open_id, user?.uid]);

  React.useEffect(() => {
    if (!tiktokUser || !user || tiktokPhotoMode !== 'direct') return;
    let cancelled = false;
    setTiktokCreator(null);
    setTiktokCreatorError('');
    void (async () => {
      try {
        const response = await fetch('/api/tiktok/publish?action=creatorInfo', {
          headers: { Authorization: `Bearer ${await user.getIdToken()}` },
        });
        const data = await response.json();
        if (!response.ok || !data.creator) throw new Error(data.error?.message || 'Could not load TikTok creator settings.');
        if (!cancelled) setTiktokCreator(data.creator);
      } catch (error: any) {
        if (!cancelled) setTiktokCreatorError(error?.message || 'Could not load TikTok creator settings.');
      }
    })();
    return () => { cancelled = true; };
  }, [tiktokPhotoMode, tiktokUser?.open_id, user?.uid]);

  const handleTikTokAuth = async () => {
    if (isAuthenticating) {
      setIsAuthenticating(false);
      return;
    }
    const popup = window.open('about:blank', 'tiktokAuth', 'width=600,height=700');
    if (!popup) {
      notify(t('allowPopups'), 'error');
      return;
    }

    setIsAuthenticating(true);
    const timeout = setTimeout(() => setIsAuthenticating(false), 10000);

    try {
      if (!user) throw new Error('Sign in to connect TikTok.');
      const res = await fetch('/api/auth/tiktok', { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      const data = await res.json();
      if (data.url) {
        popup.location.href = data.url;
      } else {
        popup.close();
        notify("Failed to get auth URL", 'error');
        clearTimeout(timeout);
        setIsAuthenticating(false);
      }
    } catch (err) {
      popup.close();
      console.error("Auth error", err);
      notify(t('authError'), 'error');
      clearTimeout(timeout);
      setIsAuthenticating(false);
    }
  };

  const handlePostToTikTokPhoto = async () => {
    if (!generatedImage || isPostingTikTok || tiktokPhotoMode === 'loading') return;
    setIsPostingTikTok(true);
    try {
      const title = [posterDetails.headline, posterDetails.cta].filter(Boolean).join(' — ').slice(0, 90) || 'AI-created image';
      let photoSource: { imageDataUrl: string } | { imageUrl: string };
      if (/^data:image\/(?:png|jpeg|webp);base64,/i.test(generatedImage)) {
        const original = await (await fetch(generatedImage)).blob();
        const file = new File([original], 'tiktok-photo.png', { type: original.type || 'image/png' });
        let imageDataUrl = await optimizedImageDataUrl(file, { maxDimension: 1600, outputType: 'image/jpeg', quality: 0.86 });
        if (imageDataUrl.length > 3_000_000) {
          imageDataUrl = await optimizedImageDataUrl(file, { maxDimension: 1200, outputType: 'image/jpeg', quality: 0.76 });
        }
        if (imageDataUrl.length > 3_500_000) throw new Error('This image is too large to send to TikTok. Download it and upload it in TikTok.');
        photoSource = { imageDataUrl };
      } else if (/^https:\/\//i.test(generatedImage)) {
        photoSource = { imageUrl: generatedImage };
      } else {
        throw new Error('This image cannot be sent to TikTok. Download it and upload it in TikTok.');
      }
      const idToken = user ? await user.getIdToken().catch(() => null) : null;
      const res = await fetch('/api/tiktok/publish-photo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({ ...photoSource, title, mode: tiktokPhotoMode, directPostOptions: {
          privacyLevel: tiktokPrivacy, allowComment: tiktokAllowComment,
          commercialDisclosure: tiktokCommercial, ownBrand: tiktokOwnBrand,
          brandedContent: tiktokBrandedContent, consent: tiktokConsent,
        } }),
      });
      const data = await res.json();
      if (res.ok) {
        notify(data.message || t('postedToTiktok'), 'success');
      } else {
        throw new Error(data.error?.message || 'Publishing failed');
      }
    } catch (error: any) {
      notify(`${t('postFailed')}: ${error.message}`, 'error');
    } finally {
      setIsPostingTikTok(false);
    }
  };

  const writePosterCopy = async (prompt: string, imageBase64?: string, productAd = false, detailedPoster = false): Promise<Pick<PosterDetails, 'headline' | 'body' | 'cta'>> => {
    const copyResponse = await fetchImageGenerate({
      action: 'posterCopy', prompt, language,
      brand: posterDetails.brand,
      imageBase64,
      ...(productAd ? { copyMode: 'productAd' } : detailedPoster ? { copyMode: 'detailedPoster' } : {}),
    });
    const copy = await copyResponse.json().catch(() => ({}));
    if (!copyResponse.ok) throw new Error(copy.error || 'Could not create poster text.');
    if (!copy.headline?.trim() || (!productAd && !copy.body?.trim())) throw new Error('AI did not write complete poster text. Please try again.');
    return { headline: copy.headline, body: copy.body, cta: copy.cta || '' };
  };

  const handleWritePosterCopy = async (prompt = posterTextPrompt.trim()) => {
    if (!prompt || loading || isWritingPosterCopy) return;
    setIsWritingPosterCopy(true);
    try {
      const baseImage = posterPhotos.length ? await composePosterPhotos(posterPhotos, true) : '';
      const copy = await writePosterCopy(prompt, baseImage ? baseImage.split(',')[1] : undefined);
      setPosterTextPrompt(prompt);
      setPosterDetails((current) => ({ ...current, ...copy }));
      lastWrittenPosterPromptRef.current = prompt;
      notify(language === 'km' ? 'បានសរសេរអត្ថបទរួច។ អ្នកអាចកែសម្រួលមុនបង្កើត Poster។' : 'Poster text is ready. You can edit it before creating the poster.', 'success');
    } catch (error: any) {
      notify(error?.message || (language === 'km' ? 'មិនអាចសរសេរអត្ថបទបានទេ។' : 'Could not write poster text.'), 'error');
    } finally {
      setIsWritingPosterCopy(false);
    }
  };

  const handleGeneratePoster = async (options: PosterGenerationOptions = {}) => {
    // Without this, a manual click while an automation-triggered generation (or
    // another manual click) is still in flight starts a second concurrent
    // request; whichever resolves last silently wins setGeneratedImage, with no
    // indication the other request was superseded.
    if (loading || isRefining) return;
    const profileVersion = profileVersionRef.current;
    setLoading(true);
    try {
      const businessContext = await getLatestBusinessBranding(user, isDemoMode);
      // What the user actually typed in the main brief box is the specific,
      // deliberate request -- it must win even when they also pressed
      // "Prompt + Poster" in the category-chip builder below (which supplies
      // options.prompt). That builder is a generic template for someone who
      // hasn't described anything yet (e.g. its "Event" chip always composes
      // "happy customers celebrating... in front of a decorated Cambodian
      // shop"); it should only be used as a fallback, never override a brief
      // the user already wrote. The one caller that legitimately needs
      // options.prompt to win -- the AI Agent automation handoff above --
      // only ever runs with posterTextPrompt still empty, so this ordering
      // doesn't change its behavior.
      const requestedPrompt = posterTextPrompt.trim() || options.prompt?.trim() || posterPrompt.trim()
        || businessContext.keyOffer || businessContext.businessDescription;
      const appreciationPoster = isAppreciationPoster(`${requestedPrompt} ${posterTextPrompt}`);
      let requestedDetails: PosterDetails = { ...posterDetails, ...options.details };
      const selectedPhotos = options.useUploadedPhoto === false ? [] : posterPhotos;
      let baseImage = selectedPhotos.length
        ? await composePosterPhotos(selectedPhotos, Boolean(posterTextPrompt.trim() || requestedDetails.body.trim()))
        : '';
      if (!options.writeCopy && posterTextPrompt.trim() && (options.refreshCopy || lastWrittenPosterPromptRef.current !== posterTextPrompt.trim())) {
        const copy = await writePosterCopy(posterTextPrompt.trim(), baseImage ? baseImage.split(',')[1] : undefined);
        requestedDetails = { ...requestedDetails, ...copy };
        setPosterDetails(requestedDetails);
        lastWrittenPosterPromptRef.current = posterTextPrompt.trim();
      }
      if (options.writeCopy && requestedPrompt && !requestedDetails.body.trim()) {
        const copy = await writePosterCopy(requestedPrompt, baseImage ? baseImage.split(',')[1] : undefined, false, true);
        requestedDetails = {
          ...requestedDetails,
          headline: options.details?.headline?.trim() || copy.headline,
          body: copy.body,
          cta: options.details?.cta?.trim() || copy.cta,
        };
        setPosterDetails(requestedDetails);
      }
      if (!requestedDetails.headline.trim()) {
        if (!requestedPrompt && !baseImage) throw new Error('Describe the product or upload a product photo first.');
        const copy = await writePosterCopy(requestedPrompt || 'Write a short headline for the uploaded product photo.', baseImage ? baseImage.split(',')[1] : undefined, true);
        requestedDetails = { ...requestedDetails, headline: copy.headline, body: requestedDetails.body || copy.body, cta: requestedDetails.cta || copy.cta };
        setPosterDetails(requestedDetails);
      }
      const effectiveBrand = requestedDetails.brand || businessContext.businessName;
      const visualDescription = baseImage || appreciationPoster ? requestedPrompt : await expandCreativeBrief({
        brief: requestedPrompt,
        mode: 'poster',
        look: options.look || requestedDetails.style,
        user, isDemoMode, businessContext,
      });
      // Only mention headline/CTA when actually filled in -- sending literal
      // `The main headline is ""` noise for an empty field confuses the prompt.
      // Framed as "creative concept/mood" rather than literal text to render:
      // asking for "clear, readable text" here directly contradicted the
      // NO_FOREIGN_TEXT_CONSTRAINT hard constraint that photorealImagePrompt adds
      // server-side (api/ai.js) -- two opposite instructions in the same final
      // prompt, which is a very plausible reason foreign-script text kept leaking
      // through despite that constraint.
      const headlineNote = requestedDetails.headline.trim() ? ` The creative concept/theme is "${requestedDetails.headline.trim()}".` : '';
      const ctaNote = requestedDetails.cta.trim() ? ` The call-to-action mood is "${requestedDetails.cta.trim()}".` : '';
      const selectedLook = options.look || (posterPromptFromBuilder ? posterPromptLook : imageLookForStyle(requestedDetails.style));
      const illustratedPoster = selectedLook === 'render3d' || selectedLook === 'illustration';
      const styleNote = options.prompt || posterPromptFromBuilder ? '' : ` Style: ${requestedDetails.style}.`;
      const sceneDirection = appreciationPoster
        ? 'Create a sincere, photo-real editorial scene of the people the request thanks, together in a believable shared gathering or collaborative moment. The visible action must communicate participation and appreciation. If the request mentions participants or supporters, show several people interacting naturally rather than a cashier handing a drink to one customer. Do not invent a specific venue, event name, achievement, or recognizable person. Avoid a generic cafe sale, product hero shot, or unrelated business scene unless the user specifically requests it.'
        : selectedLook === 'futuristic'
        ? 'Create a cinematic high-tech campaign scene with a modern Cambodian workplace, dusk city light, glowing blue holographic interfaces and warm orange accents. Keep the requested people and products large and in focus.'
        : selectedLook === 'keyvisual'
          ? 'Create a striking cinematic commercial key visual with a large hero subject, rich color, dramatic depth and premium lighting.'
          : illustratedPoster
            ? 'Follow the selected illustration or 3D cartoon style with one clear focal subject.'
            : 'Compose a premium real-camera product advertisement with the exact product as the unmistakable hero, large and sharply focused. Use believable ingredient or lifestyle details around it, layered foreground and background depth, beautifully shaped light, realistic surfaces and rich color. Keep packaging, brand colors and label details faithful to any uploaded product photo.';
      const layoutDirection = appreciationPoster
        ? 'Keep faces and genuine group interaction prominent in the middle of the frame; leave the upper-left area quiet for a short headline that the app draws afterward.'
        : posterLayout === 'editorial'
        ? 'Place the main person or product in the right half; the left side stays visually simple for real typography added afterward.'
        : posterLayout === 'fresh'
          ? 'Keep the main product or scene large in the center and lower half, with clean light color around it.'
          : posterLayout === 'campaign'
            ? 'Keep the hero product large in the center and lower two-thirds, with contextual elements creating depth and movement around it; leave a quieter upper-left area for real typography added afterward. Make it read like a polished social product campaign at thumbnail size.'
            : 'Keep the important subject within the central 80% for a smaller rounded photo frame.';
      const fullPrompt = `Create the visual background for a professionally designed ${appreciationPoster ? 'appreciation or thank-you' : 'marketing'} poster${effectiveBrand && !appreciationPoster ? ` for the brand "${effectiveBrand}"` : ''}.${headlineNote}${ctaNote}${styleNote}
      Visual description: ${visualDescription}.
      ${sceneDirection} ${layoutDirection} ${appreciationPoster ? 'Show the people or gathering named in the request. Every visible detail must support that occasion; do not insert a product transaction or unrelated customer-service action.' : 'Make the product or service described in the visual description immediately recognizable. Every visible prop must support that subject. Do not replace it with a generic box, unrelated food, or a stock lifestyle scene.'} The app renders the headline and call-to-action itself, so do not paint text or poster typography inside the image.

      CRITICAL INSTRUCTION:
      - The current UI language is: ${language === 'km' ? 'Khmer' : 'English'}.
      - If the UI language is Khmer, ensure the visual style and mood reflect a Cambodian/Khmer aesthetic.
      - If the brand/headline/visual description is in Khmer, prioritize the Khmer aesthetic.
      - Do NOT render the brand name, headline, or call-to-action as literal on-image text -- treat them only as creative direction for the mood, subject, and styling of the photo.`;

      if (!baseImage) {
        const response = await fetchImageGenerate({ action: 'imageGenerate', prompt: fullPrompt, aspectRatio: options.aspectRatio || '3:4', look: selectedLook });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Image generation failed.');
        baseImage = data.imageUrl;
      }
      const posterImage = await overlayPosterText(baseImage, requestedDetails.headline, requestedDetails.body, requestedDetails.cta, posterLayout, selectedPhotos.length > 0);
      const finalImage = await applyLogoWatermark(posterImage, businessContext.logoDataUrl);
      if (profileVersion !== profileVersionRef.current) return;
      setGeneratedImage(finalImage);
      setGeneratedTool('poster');
      setEditableBaseImage(baseImage);
      setEditRequests([]);
      setPreviousImages([]);
      void persistImageHistory(finalImage, requestedDetails.headline || requestedPrompt, {
        tool: 'poster',
        posterPrompt: requestedPrompt,
        posterLayout,
        sourcePhotoNames: selectedPhotos.map((photo) => photo.name),
        posterTextPrompt,
        posterDetails: { ...requestedDetails, brand: effectiveBrand },
      });
    } catch (error: any) {
      if (profileVersion !== profileVersionRef.current) return;
      console.error(error);
      if (options.writeCopy && /poster text|complete poster text/i.test(error?.message || '')) {
        notify(error.message, 'error');
        return;
      }
      if (error?.name === 'AbortError') {
        notify(
          language === 'km'
            ? 'ការបង្កើតរូបភាពចំណាយពេលយូរពេក។ សូមសាកល្បងម្ដងទៀត។'
            : 'Image generation took too long. Please try again.',
          'error',
        );
        return;
      }
      if (/OPEN_ROUTER_API_KEY|api key/i.test(error.message || '')) {
        setNeedsApiKey(true);
      }
      notify(t('errorGeneratingPoster'), 'error');
    } finally {
      if (profileVersion === profileVersionRef.current) setLoading(false);
    }
  };

  const handleGenerateImage = async (promptOverride?: string, aspectRatioOverride?: string, lookOverride?: string) => {
    if (loading || isRefining) return;
    const profileVersion = profileVersionRef.current;
    const prompt = typeof promptOverride === 'string' ? promptOverride.trim() : visualPrompt.trim();
    const aspectRatio = typeof aspectRatioOverride === 'string' ? aspectRatioOverride : visualAspectRatio;
    if (!prompt && !visualReference) return;
    setLoading(true);
    try {
      const businessContext = await getLatestBusinessBranding(user, isDemoMode);
      const style = VISUAL_STYLES.find((option) => option.id === visualStyle) || VISUAL_STYLES[0];
      const expandedPrompt = await expandCreativeBrief({
        brief: prompt, mode: 'image', look: lookOverride || style.direction,
        user, isDemoMode, businessContext,
        referenceImageDataUrl: visualReference?.dataUrl || '',
      });
      const photoBrief = expandedPrompt || 'Design a polished commercial image from the attached user photo. Keep its main subject recognizable; improve the light, composition and background.';
      const styledPrompt = typeof promptOverride === 'string' || visualPromptFromBuilder ? photoBrief : `${photoBrief}\nVISUAL STYLE: ${style.direction}`;
      const brandedPrompt = businessContext.businessName
        ? `${styledPrompt}\nThis visual is for ${businessContext.businessName}; do not render the name as generated text because the saved logo is applied afterward.`
        : styledPrompt;
      const selectedLook = lookOverride || (visualPromptFromBuilder ? visualPromptLook : style.look);
      const response = await fetchImageGenerate({ action: 'imageGenerate', prompt: brandedPrompt, aspectRatio, look: selectedLook, referenceImage: visualReference?.dataUrl });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Image generation failed.');
      const finalImage = await applyLogoWatermark(data.imageUrl, businessContext.logoDataUrl);
      if (profileVersion !== profileVersionRef.current) return;
      setGeneratedImage(finalImage);
      setGeneratedTool('visual');
      setEditableBaseImage(data.imageUrl);
      setEditRequests([]);
      setPreviousImages([]);
      void persistImageHistory(finalImage, prompt, { tool: 'visual', visualPrompt: prompt, visualStyle, visualAspectRatio: aspectRatio });
    } catch (error: any) {
      if (profileVersion !== profileVersionRef.current) return;
      console.error(error);
      if (error?.name === 'AbortError') {
        notify(
          language === 'km'
            ? 'ការបង្កើតរូបភាពចំណាយពេលយូរពេក។ សូមសាកល្បងម្ដងទៀត។'
            : 'Image generation took too long. Please try again.',
          'error',
        );
        return;
      }
      if (/OPEN_ROUTER_API_KEY|api key/i.test(error.message || '')) {
        setNeedsApiKey(true);
      }
      notify(t('errorGeneratingPoster'), 'error');
    } finally {
      if (profileVersion === profileVersionRef.current) setLoading(false);
    }
  };

  React.useEffect(() => {
    if (!automationRequest || automationRequest.kind !== 'image') return;
    if (handledAutomationRef.current === automationRequest.id) return;

    handledAutomationRef.current = automationRequest.id;
    const isPosterRequest = automationRequest.imageMode === 'poster';
    setActiveTool(isPosterRequest ? 'poster' : 'visual');
    if (isPosterRequest) {
      const automatedDetails: Partial<PosterDetails> = {
        headline: automationRequest.headline?.trim() || '',
        body: '',
        cta: automationRequest.cta?.trim() || '',
        style: automationRequest.posterStyle?.trim() || 'Modern',
      };
      setPosterPrompt(automationRequest.prompt);
      setPosterPromptFromBuilder(false);
      setPosterPromptLook('photo');
      setPosterDetails((current) => ({ ...current, ...automatedDetails }));
      setAutomationNotice(
        language === 'km'
          ? `Agent កំពុងសរសេរអត្ថបទពេញលេញ និងបង្កើត Poster សម្រាប់ ${automationRequest.platform}។`
          : `The agent is writing complete copy and creating a ${automationRequest.platform} poster.`,
      );
      onAutomationConsumed?.(automationRequest.id);
      void handleGeneratePoster({
        prompt: automationRequest.prompt,
        details: automatedDetails,
        aspectRatio: automationRequest.aspectRatio,
        useUploadedPhoto: false,
        writeCopy: true,
      });
      return;
    }

    setVisualPrompt(automationRequest.prompt);
    setVisualPromptFromBuilder(false);
    setVisualPromptLook('photo');
    setAutomationNotice(
      language === 'km'
        ? `Agent បានរៀប prompt សម្រាប់ ${automationRequest.platform} ហើយកំពុងបង្កើតរូបភាពស្វ័យប្រវត្តិ។`
        : `The agent prepared a ${automationRequest.platform} brief and started automatic image creation.`,
    );
    onAutomationConsumed?.(automationRequest.id);
    void handleGenerateImage(automationRequest.prompt, automationRequest.aspectRatio);
  }, [automationRequest?.id]);

  const handleRefineImage = async () => {
    const instruction = editPrompt.trim();
    if (!generatedImage || !instruction || loading || isRefining) return;
    const profileVersion = profileVersionRef.current;
    setIsRefining(true);
    try {
      const referenceUrl = editableBaseImage || generatedImage;
      const referenceResponse = await fetch(referenceUrl);
      if (!referenceResponse.ok) throw new Error('Could not read this image for editing.');
      const referenceBlob = await referenceResponse.blob();
      if (!referenceBlob.type.startsWith('image/')) throw new Error('The selected result is not an image.');
      let referenceImage = await optimizedImageDataUrl(new File([referenceBlob], 'edit-reference.jpg', { type: referenceBlob.type }), {
        maxDimension: 1200, outputType: 'image/jpeg', quality: 0.82,
      });
      if (referenceImage.length > 3_000_000) {
        referenceImage = await optimizedImageDataUrl(new File([referenceBlob], 'edit-reference.jpg', { type: referenceBlob.type }), {
          maxDimension: 900, outputType: 'image/jpeg', quality: 0.68,
        });
      }
      if (referenceImage.length > 3_000_000) throw new Error('This image is too large to edit.');
      const response = await fetchImageGenerate({
        action: 'imageRefine', prompt: instruction, referenceImage,
        editScope: imageEditScopeForPrompt(instruction),
        aspectRatio: generatedTool === 'poster' ? '3:4' : visualAspectRatio,
      });
      const data = await response.json();
      if (!response.ok || !data.imageUrl) throw new Error(data.error || 'Could not edit this image.');
      const branding = await getLatestBusinessBranding(user, isDemoMode).catch(() => ({ logoDataUrl: '' }));
      const editedBase = data.imageUrl as string;
      const posterWithText = generatedTool === 'poster' && editableBaseImage
        ? await overlayPosterText(editedBase, posterDetails.headline, posterDetails.body, posterDetails.cta, posterLayout, posterPhotos.length > 1)
        : editedBase;
      const editedImage = editableBaseImage
        ? await applyLogoWatermark(posterWithText, branding.logoDataUrl)
        : posterWithText;
      if (profileVersion !== profileVersionRef.current) return;
      setPreviousImages((current) => [...current, { image: generatedImage, base: editableBaseImage }]);
      setGeneratedImage(editedImage);
      setEditableBaseImage(editedBase);
      setEditRequests((current) => [...current, instruction]);
      setEditPrompt('');
      void persistImageHistory(editedImage, instruction, {
        tool: generatedTool,
        editInstruction: instruction,
        posterDetails,
        posterLayout,
        visualPrompt,
        visualStyle,
        visualAspectRatio,
      });
    } catch (error: any) {
      if (profileVersion === profileVersionRef.current) {
        notify(error?.message || (language === 'km' ? 'មិនអាចកែរូបភាពបានទេ។ សូមព្យាយាមម្ដងទៀត។' : 'Could not edit the image. Please try again.'), 'error');
      }
    } finally {
      if (profileVersion === profileVersionRef.current) setIsRefining(false);
    }
  };

  const undoImageEdit = () => {
    const previous = previousImages.at(-1);
    if (!previous || isRefining) return;
    setGeneratedImage(previous.image);
    setEditableBaseImage(previous.base);
    setPreviousImages((current) => current.slice(0, -1));
    setEditRequests((current) => current.slice(0, -1));
  };


  const handleDownload = () => {
    if (generatedImage) {
      const link = document.createElement('a');
      link.href = generatedImage;
      link.download = `idea2sale-image-${Date.now()}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
  };

  const handleScheduleThisImage = async () => {
    if (!generatedImage) return;
    // Telegram (and most platforms) reject captions over ~1024 characters, and the raw
    // generation prompt can easily run to several times that — cap it so scheduling
    // never silently fails.
    let caption = activeTool === 'poster'
      ? `${posterDetails.headline} — ${posterDetails.cta}`.slice(0, 90)
      : visualPrompt.trim().slice(0, 900);

    // The 'visual' tool has no caption of its own -- without this, the raw English
    // image-generation prompt (e.g. "Create a highly realistic full-body portrait
    // of...") went out as the post caption, which reads as an unfinished AI prompt
    // rather than real marketing copy. Best-effort only: any failure here just
    // keeps the raw-prompt fallback above rather than blocking scheduling.
    if (activeTool === 'visual') {
      setIsGeneratingScheduleCaption(true);
      try {
        const businessContext = await getLatestBusinessBranding(user, isDemoMode);
        const response = await fetchImageGenerate({ action: 'videoCaption', prompt: visualPrompt, language, businessContext });
        const data = await response.json();
        if (response.ok && typeof data?.text === 'string' && data.text.trim()) {
          caption = data.text.trim().slice(0, 900);
        }
      } catch (error) {
        console.error('Caption generation for scheduling failed, using the raw prompt instead:', error);
      } finally {
        setIsGeneratingScheduleCaption(false);
      }
    }

    onScheduleHandoff?.({
      id: `${Date.now()}-image`,
      kind: 'image',
      mediaDataUrl: generatedImage,
      mediaName: `idea2sale-image-${Date.now()}.png`,
      caption,
    });
  };

  return (
    <div className="max-w-6xl mx-auto space-y-10">
      <ToastHost />
      {automationNotice && (
        <div className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-4 text-sm font-semibold text-emerald-800">
          <Sparkles size={18} className="shrink-0" />
          <span>{automationNotice}</span>
        </div>
      )}
      <header className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
        <div>
          <h2 className="text-4xl font-display font-bold text-brand-700 tracking-tight flex items-center gap-3 dark:text-brand-400">
            {t('posterGenTitle')}
            <ImageIcon className="text-brand-500" size={32} />
          </h2>
          <p className="text-slate-500 mt-1 text-lg dark:text-slate-400">{t('posterGenSubtitle')}</p>
        </div>
      </header>

      <BusinessPublishingContext user={user} isDemoMode={isDemoMode} account={tiktokUser?.display_name || tiktokUser?.username} />
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 space-y-8">
          <div className="glass p-5 sm:p-7 rounded-[2rem] space-y-5 relative overflow-hidden">
            <div className="flex flex-wrap gap-1.5 rounded-2xl border border-brand-200 bg-brand-100/50 p-1.5" role="group" aria-label={language === 'km' ? 'ជ្រើសរើសប្រភេទមាតិកា' : 'Choose what to create'}>
              {[
                { id: 'poster', label: t('posterMaker'), icon: ImageIcon },
                { id: 'visual', label: t('imageGen'), icon: Sparkles },
              ].map((tool) => (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => setActiveTool(tool.id as ToolType)}
                  aria-pressed={activeTool === tool.id}
                  className={cn(
                    'flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-all whitespace-nowrap',
                    activeTool === tool.id
                      ? 'bg-white text-brand-700 shadow-md dark:bg-slate-800 dark:text-brand-400'
                      : 'text-brand-500 hover:text-brand-800'
                  )}
                >
                  <tool.icon size={18} />
                  {tool.label}
                </button>
              ))}
            </div>
            {activeTool === 'poster' ? (
              <div className="space-y-5">
                <div className="space-y-2">
                  <label htmlFor="poster-photo-upload" className="text-[10px] font-bold uppercase tracking-widest text-brand-400">
                    {language === 'km' ? 'រូបភាពសម្រាប់ Poster (ជម្រើស)' : 'Photo for poster (optional)'}
                  </label>
                  <input
                    ref={posterPhotoInputRef}
                    id="poster-photo-upload"
                    type="file"
                    accept="image/*"
                    multiple
                    disabled={loading || isReadingPosterPhoto || posterPhotos.length >= MAX_POSTER_PHOTOS}
                    className="sr-only"
                    onChange={(event) => {
                      void handlePosterPhotosSelected(Array.from(event.target.files || []));
                      event.target.value = '';
                    }}
                  />
                  {posterPhotos.length < MAX_POSTER_PHOTOS && (
                    <label htmlFor="poster-photo-upload" className="flex cursor-pointer items-center gap-3 rounded-2xl border border-dashed border-brand-300 bg-brand-50 p-4 text-sm font-semibold text-brand-700 hover:bg-brand-100 dark:border-slate-600 dark:bg-slate-800 dark:text-brand-300">
                      {isReadingPosterPhoto ? <Loader2 size={22} className="animate-spin" /> : <Upload size={22} />}
                      <span>{language === 'km' ? `បន្ថែមរូបភាព (${posterPhotos.length}/${MAX_POSTER_PHOTOS})` : `Add photos (${posterPhotos.length}/${MAX_POSTER_PHOTOS})`}</span>
                    </label>
                  )}
                  {posterPhotos.length > 0 && <div className="grid grid-cols-2 gap-2">
                    {posterPhotos.map((photo, index) => <div key={`${photo.name}-${index}`} className="relative overflow-hidden rounded-xl border border-brand-200 bg-brand-50 dark:border-slate-600 dark:bg-slate-800">
                      <img src={photo.dataUrl} alt={photo.name} className="h-28 w-full object-cover" />
                      <p className="truncate px-2 py-1 text-xs text-slate-600 dark:text-slate-300">{photo.name}</p>
                      <button type="button" disabled={loading || isWritingPosterCopy} onClick={() => { setPosterPhotos((current) => current.filter((_, photoIndex) => photoIndex !== index)); lastWrittenPosterPromptRef.current = ''; }} aria-label={language === 'km' ? `ដករូបភាព ${index + 1}` : `Remove photo ${index + 1}`} className="absolute right-1 top-1 rounded-full bg-white p-1 text-slate-700 shadow disabled:opacity-50"><X size={16} /></button>
                    </div>)}
                  </div>}
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {language === 'km' ? 'អាចជ្រើសរូបបានរហូតដល់ ៤។ រូបទាំងអស់នឹងបង្ហាញក្នុង Poster តែមួយ។' : 'Choose up to four photos. All selected photos will appear in one poster.'}
                  </p>
                </div>
                <div className="space-y-2">
                  <label htmlFor="poster-text-prompt" className="text-[10px] font-bold uppercase tracking-widest text-brand-400">{language === 'km' ? 'ប្រាប់ AI ថាចង់បង្កើត Poster អំពីអ្វី' : 'Tell AI what this poster should say'}</label>
                  <textarea id="poster-text-prompt" value={posterTextPrompt} onChange={(event) => { setPosterTextPrompt(event.target.value); lastWrittenPosterPromptRef.current = ''; }}
                    placeholder={language === 'km' ? 'ឧ. យករូបនេះធ្វើ Poster ថ្លែងអំណរគុណដល់អតិថិជនដែលបានគាំទ្រយើង' : 'E.g. Use these photos to make a heartfelt thank-you poster for our customers'}
                    className="h-24 w-full resize-none rounded-2xl border border-brand-200 bg-brand-50 p-4 text-sm outline-none focus:ring-2 focus:ring-brand-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={loading || isWritingPosterCopy} onClick={() => {
                      const prompt = /ថ្លែងអំណរគុណ|អរគុណ|thank/i.test(posterTextPrompt)
                        ? posterTextPrompt.trim()
                        : language === 'km'
                          ? 'សរសេរសារថ្លែងអំណរគុណដ៏ស្មោះស្ម័គ្រដល់អ្នកចូលរួម និងអ្នកគាំទ្រដែលមាននៅក្នុងរូបភាព។ រៀបរាប់ពីតម្លៃនៃការចូលរួមរបស់ពួកគេ ដោយមិនប្រឌិតឈ្មោះ ឬលទ្ធផលព្រឹត្តិការណ៍។'
                          : 'Write a sincere, complete thank-you message for the participants and supporters shown in the photos. Explain why their involvement matters without inventing names or event outcomes.';
                      void handleWritePosterCopy(prompt);
                    }} className="rounded-xl border border-brand-300 bg-brand-50 px-4 py-2.5 text-sm font-semibold text-brand-700 hover:bg-brand-100 disabled:opacity-50 dark:bg-slate-800 dark:text-brand-300">
                      {language === 'km' ? '🙏 បង្កើតសារថ្លែងអំណរគុណ' : '🙏 Write a thank-you message'}
                    </button>
                    <button type="button" disabled={!posterTextPrompt.trim() || loading || isWritingPosterCopy} onClick={() => void handleWritePosterCopy()}
                      className="rounded-xl bg-brand-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-50">
                      {isWritingPosterCopy ? (language === 'km' ? 'កំពុងសរសេរ…' : 'Writing…') : (language === 'km' ? '✨ បង្កើតអត្ថបទពីសំណើ' : '✨ Write text from prompt')}
                    </button>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">{language === 'km' ? 'AI នឹងសរសេរចំណងជើង និងសារពេញលេញ។ ពិនិត្យ និងកែអត្ថបទខាងក្រោម មុនបង្កើត Poster។' : 'AI writes the headline and complete message. Review and edit them below before creating the poster.'}</p>
                </div>
                <details className="rounded-2xl border border-brand-200 bg-brand-50/50 p-4 dark:border-slate-700 dark:bg-slate-800/50">
                  <summary className="cursor-pointer text-sm font-semibold text-brand-700 dark:text-brand-300">{language === 'km' ? 'ជម្រើសបន្ថែមសម្រាប់រូបភាព' : 'More image direction'}</summary>
                  <div className="mt-4"><PromptBuilder compact mode="poster" language={language} user={user} isDemoMode={isDemoMode} onPromptChange={(prompt, look) => { setPosterPrompt(prompt); setPosterPromptLook(imageLookForStyle(look)); setPosterPromptFromBuilder(true); }}
                    onGenerate={(prompt, look) => void handleGeneratePoster({ prompt, look: imageLookForStyle(look) })} busy={loading || isReadingPosterPhoto || isRefining} /></div>
                </details>
                <div className="space-y-2">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-brand-400">{language === 'km' ? 'ប្លង់ Poster' : 'Poster layout'}</p>
                  <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={language === 'km' ? 'ជ្រើសប្លង់ Poster' : 'Choose poster layout'}>
                    {POSTER_LAYOUTS.map((layout) => (
                      <button key={layout.id} type="button" role="radio" aria-checked={posterLayout === layout.id}
                        onClick={() => setPosterLayout(layout.id)} disabled={loading}
                        className={cn('rounded-xl border p-2 text-left transition-colors disabled:opacity-60', posterLayout === layout.id
                          ? 'border-brand-500 ring-2 ring-brand-500/30' : 'border-brand-200 hover:border-brand-400 dark:border-slate-600')}>
                        <span className={cn('block h-12 rounded-lg bg-gradient-to-br', layout.colors)} aria-hidden="true" />
                        <span className="mt-2 block text-xs font-bold text-slate-700 dark:text-slate-200">{language === 'km' ? layout.labelKm : layout.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-5">
                  <div className="space-y-2">
                    <label className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">{t('brandName')}</label>
                    <input
                      type="text"
                      value={posterDetails.brand}
                      onChange={(e) => setPosterDetails({...posterDetails, brand: e.target.value})}
                      placeholder="e.g., Brown Coffee"
                      className="w-full p-4 rounded-2xl bg-brand-50 border border-brand-200 text-sm focus:ring-2 focus:ring-brand-500 outline-none transition-all dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">{t('style')}</label>
                    <select
                      value={posterDetails.style}
                      onChange={(e) => { setPosterDetails({...posterDetails, style: e.target.value}); setPosterPromptFromBuilder(false); }}
                      className="w-full p-4 rounded-2xl bg-brand-50 border border-brand-200 text-sm focus:ring-2 focus:ring-brand-500 outline-none transition-all dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100"
                    >
                      <option>Modern</option>
                      <option>Vintage</option>
                      <option>Minimalist</option>
                      <option>Luxury</option>
                      <option>Cyberpunk</option>
                      <option>Cinematic documentary</option>
                      <option>Professional promotional</option>
                      <option>Inspirational storytelling</option>
                      <option>Educational</option>
                    </select>
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">{t('mainHeadline')}</label>
                  <input
                    type="text"
                    value={posterDetails.headline}
                    onChange={(e) => setPosterDetails({...posterDetails, headline: e.target.value})}
                    placeholder="e.g., Best Coffee in Town"
                    className="w-full p-4 rounded-2xl bg-brand-50 border border-brand-200 text-sm focus:ring-2 focus:ring-brand-500 outline-none transition-all dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">{language === 'km' ? 'ខ្លឹមសារលើ Poster' : 'Poster message'}</label>
                  <textarea value={posterDetails.body} onChange={(e) => setPosterDetails({ ...posterDetails, body: e.target.value })}
                    placeholder={language === 'km' ? 'សារពេញលេញនឹងបង្ហាញនៅទីនេះក្រោយបង្កើតតាម prompt' : 'The complete message will appear here after generation'}
                    className="h-28 w-full resize-none rounded-2xl border border-brand-200 bg-brand-50 p-4 text-sm outline-none focus:ring-2 focus:ring-brand-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">{t('callToAction')}</label>
                  <input
                    type="text"
                    value={posterDetails.cta}
                    onChange={(e) => setPosterDetails({...posterDetails, cta: e.target.value})}
                    placeholder="e.g., Order Now"
                    className="w-full p-4 rounded-2xl bg-brand-50 border border-brand-200 text-sm focus:ring-2 focus:ring-brand-500 outline-none transition-all dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-5">
                <div className="space-y-2">
                  <label htmlFor="visual-reference-upload" className="text-[10px] font-bold uppercase tracking-widest text-brand-400">
                    {language === 'km' ? 'រូបគំរូសម្រាប់បង្កើតរូបភាពថ្មី' : 'Your photo as a visual reference'}
                  </label>
                  <input id="visual-reference-upload" type="file" accept="image/png,image/jpeg,image/webp,image/*"
                    disabled={loading}
                    onChange={async (event) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      if (!file) return;
                      try {
                        const dataUrl = await optimizedImageDataUrl(file, { maxDimension: 1200, outputType: 'image/jpeg', quality: 0.85 });
                        if (dataUrl.length > 3_000_000) throw new Error('Reference photo is too large.');
                        setVisualReference({ dataUrl, name: file.name });
                      } catch {
                        notify(language === 'km' ? 'មិនអាចបើករូបនេះបានទេ។' : 'Could not open this photo.', 'error');
                      }
                    }}
                    className="block w-full rounded-xl border border-brand-200 bg-brand-50 p-3 text-sm dark:border-slate-600 dark:bg-slate-800" />
                  {visualReference && <div className="flex items-center gap-3 rounded-xl border border-brand-200 p-2 dark:border-slate-600">
                    <img src={visualReference.dataUrl} alt={visualReference.name} className="h-16 w-16 rounded-lg object-cover" />
                    <span className="min-w-0 flex-1 truncate text-xs">{visualReference.name}</span>
                    <button type="button" onClick={() => setVisualReference(null)} disabled={loading}
                      className="rounded-lg px-2 py-1 text-xs font-semibold text-red-600 disabled:opacity-50">
                      {language === 'km' ? 'ដករូប' : 'Remove'}
                    </button>
                  </div>}
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {language === 'km' ? 'AI នឹងរក្សាផលិតផលឬមនុស្សក្នុងរូបឲ្យស្គាល់បាន ហើយកែលម្អពន្លឺ ប្លង់ និងផ្ទៃខាងក្រោយ។' : 'AI keeps the main subject recognizable while improving lighting, composition, and background.'}
                  </p>
                </div>
                <details className="rounded-2xl border border-brand-200 bg-brand-50/50 p-4 dark:border-slate-700 dark:bg-slate-800/50">
                  <summary className="cursor-pointer text-sm font-semibold text-brand-700 dark:text-brand-300">{language === 'km' ? 'ជំនួយរៀបចំសំណើលម្អិត' : 'Help me describe the image'}</summary>
                  <div className="mt-4"><PromptBuilder mode="image" language={language} user={user} isDemoMode={isDemoMode} onPromptChange={(prompt, look) => { setVisualPrompt(prompt); setVisualPromptLook(imageLookForStyle(look)); setVisualPromptFromBuilder(true); }}
                    onGenerate={(prompt, look) => void handleGenerateImage(prompt, undefined, imageLookForStyle(look))} busy={loading || isRefining} /></div>
                </details>
                <div className="space-y-2">
                  <label htmlFor="visual-style" className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">{t('style')}</label>
                  <select id="visual-style" value={visualStyle} onChange={(event) => { setVisualStyle(event.target.value as VisualStyle); setVisualPromptFromBuilder(false); }}
                    disabled={loading}
                    className="w-full p-4 rounded-2xl bg-brand-50 border border-brand-200 text-sm focus:ring-2 focus:ring-brand-500 outline-none transition-all dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100">
                    {VISUAL_STYLES.map((style) => <option key={style.id} value={style.id}>{style.label}</option>)}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">{language === 'km' ? 'សមាមាត្ររូបភាព' : 'Aspect ratio'}</label>
                  <div className="grid grid-cols-3 gap-2 rounded-2xl border border-brand-200 bg-brand-50 p-2" role="group" aria-label={language === 'km' ? 'ជ្រើសសមាមាត្ររូបភាព' : 'Choose image aspect ratio'}>
                    {(['1:1', '9:16', '16:9'] as const).map((ratio) => (
                      <button key={ratio} type="button" onClick={() => setVisualAspectRatio(ratio)} disabled={loading}
                        aria-pressed={visualAspectRatio === ratio}
                        className={cn('rounded-xl px-2 py-3 text-sm font-semibold disabled:opacity-60', visualAspectRatio === ratio
                          ? 'bg-white text-brand-700 shadow-sm dark:bg-slate-700 dark:text-brand-300'
                          : 'text-brand-500 hover:bg-white/70 dark:text-slate-300 dark:hover:bg-slate-700/70')}>
                        {ratio}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <label htmlFor="visual-concept" className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">{t('visualConcept')}</label>
                  <textarea id="visual-concept"
                    value={visualPrompt}
                    onChange={(e) => setVisualPrompt(e.target.value)}
                    placeholder="Describe a realistic product photo: subject, setting, camera angle, lighting, background..."
                    className="w-full h-56 p-5 rounded-2xl bg-brand-50 border border-brand-200 focus:ring-2 focus:ring-brand-500 outline-none transition-all resize-none dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100"
                  />
                </div>
              </div>
            )}

            <button
              onClick={() => {
                if (activeTool === 'poster') {
                  void handleGeneratePoster();
                } else {
                  void handleGenerateImage();
                }
              }}
              disabled={loading || isWritingPosterCopy || isReadingPosterPhoto || (activeTool === 'visual'
                ? !visualPrompt.trim() && !visualReference
                : !posterTextPrompt.trim() && !posterPrompt.trim() && !posterPhotos.length && !posterDetails.headline.trim() && !posterDetails.body.trim())}
              className="w-full bg-gradient-to-r from-brand-600 to-crab-shell hover:from-brand-700 hover:to-crab-shell/90 text-white font-bold py-5 rounded-2xl flex items-center justify-center gap-3 transition-all shadow-xl shadow-brand-500/20"
            >
              {loading ? <Loader2 className="animate-spin" /> : posterPhotos.length && activeTool === 'poster' ? <ImageIcon size={22} /> : <Sparkles size={22} />}
              <span className="text-lg">{loading ? t('generatingMagic') : posterPhotos.length && activeTool === 'poster' ? (language === 'km' ? 'បង្កើត Poster ពីរូបទាំងនេះ' : 'Create poster from photos') : t('generateWithAi')}</span>
            </button>
          </div>
        </div>

        <div className="lg:col-span-7">
          <div className="glass p-8 rounded-[2.5rem] min-h-[600px] flex flex-col relative overflow-hidden">
            <div className="flex justify-between items-center mb-8">
              <h3 className="text-xl font-bold text-brand-700 flex items-center gap-2 dark:text-brand-400">
                <div className="w-2 h-6 bg-brand-500 rounded-full" />
                {t('aiGenerationResult')}
              </h3>
              {generatedImage && (
                <motion.button
                  whileHover={{ scale: 1.06 }}
                  whileTap={{ scale: 0.94 }}
                  onClick={handleDownload}
                  className="p-3 bg-brand-50 text-brand-500 hover:bg-brand-100 rounded-xl transition-all border border-brand-200"
                >
                  <Download size={20} />
                </motion.button>
              )}
            </div>

            <div className="flex-1 flex flex-col">
              {!generatedImage && !loading && (
                <div className="flex-1 flex flex-col items-center justify-center text-brand-300 space-y-6">
                  <div className="w-24 h-24 bg-brand-50 rounded-[2rem] flex items-center justify-center border border-brand-100 shadow-inner">
                    <ImageIcon size={40} className="text-brand-200" />
                  </div>
                  <div className="text-center">
                    <p className="text-lg font-medium text-brand-500">{t('readyToCreate')}</p>
                    <p className="text-sm">{t('imageWillAppear')}</p>
                  </div>
                </div>
              )}

              {loading && !generatedImage && (
                <div className="flex-1 flex flex-col items-center justify-center space-y-6">
                  <div className="relative">
                    <div className="w-20 h-20 border-4 border-brand-100 border-t-brand-600 rounded-full animate-spin" />
                    <Sparkles className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-brand-600 animate-pulse" size={24} />
                  </div>
                  <div className="text-center">
                    <p className="text-xl font-bold text-brand-700 animate-pulse">{t('craftingMasterpiece')}</p>
                    <p className="text-brand-500">{t('takesFewSeconds')}</p>
                  </div>
                </div>
              )}

              <AnimatePresence mode="wait">
                {generatedImage && (
                  <motion.div
                    initial={{ opacity: 0, scale: 0.95 }}
                    animate={{ opacity: 1, scale: 1 }}
                    className="rounded-3xl overflow-hidden shadow-2xl border-8 border-white group relative dark:border-slate-700"
                  >
                    <img
                      src={generatedImage}
                      alt={language === 'km' ? 'Poster ដែលបានបង្កើត' : 'Created poster'}
                      className="w-full h-auto transition-transform duration-700 group-hover:scale-105"
                      referrerPolicy="no-referrer"
                    />
                  </motion.div>
                )}
              </AnimatePresence>

              {generatedImage && (
                <section className="mt-6 rounded-3xl border border-brand-200 bg-white/90 p-5 shadow-sm dark:border-slate-700 dark:bg-slate-800/90" aria-label={language === 'km' ? 'កែរូបភាពបន្ត' : 'Refine this image'}>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h4 className="flex items-center gap-2 text-base font-bold text-brand-800 dark:text-brand-300"><Sparkles size={18} />{language === 'km' ? 'កែរូបភាពបន្ត' : 'Refine this image'}</h4>
                      <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{language === 'km' ? 'ប្រាប់តែចំណុចដែលចង់កែ។ AI នឹងប្រើរូបនេះជាគំរូ និងរក្សាផ្នែកផ្សេងៗ។ ការកែម្ដងប្រើក្រេឌីតរូបភាព ១។' : 'Describe one change. AI uses this result as the reference and keeps the rest. Each edit uses 1 image credit.'}</p>
                    </div>
                    {previousImages.length > 0 && (
                      <button type="button" onClick={undoImageEdit} disabled={isRefining} className="flex shrink-0 items-center gap-1.5 rounded-xl border border-brand-200 px-3 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50 disabled:opacity-50 dark:border-slate-600 dark:text-brand-300">
                        <Undo2 size={16} />{language === 'km' ? 'ត្រឡប់ក្រោយ' : 'Undo'}
                      </button>
                    )}
                  </div>
                  {editRequests.length > 0 && <div className="mt-4 flex max-h-28 flex-col gap-2 overflow-y-auto" aria-live="polite">
                    {editRequests.map((request, index) => <p key={`${index}-${request}`} className="self-end rounded-2xl rounded-br-sm bg-brand-100 px-3 py-2 text-sm text-brand-900 dark:bg-slate-700 dark:text-slate-100">{request}</p>)}
                  </div>}
                  <div className="mt-4 flex items-end gap-2">
                    <label htmlFor="image-followup-edit" className="sr-only">{language === 'km' ? 'ប្រាប់អ្វីដែលចង់កែ' : 'Describe the change'}</label>
                    <textarea id="image-followup-edit" value={editPrompt} onChange={(event) => setEditPrompt(event.target.value)} rows={2} maxLength={1200} disabled={isRefining}
                      placeholder={language === 'km' ? 'ឧ. ប្ដូរផ្ទៃខាងក្រោយឲ្យភ្លឺជាងមុន តែរក្សាផលិតផលដដែល' : 'E.g. Make only the background brighter; keep the product unchanged'}
                      onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void handleRefineImage(); } }}
                      className="min-h-14 flex-1 resize-y rounded-2xl border border-brand-200 bg-brand-50 px-4 py-3 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100" />
                    <button type="button" onClick={() => void handleRefineImage()} disabled={!editPrompt.trim() || isRefining || loading} className="flex h-14 shrink-0 items-center gap-2 rounded-2xl bg-brand-600 px-4 font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
                      {isRefining ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />}
                      <span className="hidden sm:inline">{language === 'km' ? 'កែរូប' : 'Apply edit'}</span>
                    </button>
                  </div>
                  {isRefining && <p className="mt-2 text-xs text-brand-600" role="status">{language === 'km' ? 'កំពុងកែរូបភាព… រូបបច្ចុប្បន្ននៅតែអាចមើលបាន។' : 'Editing… Your current image stays available.'}</p>}
                </section>
              )}

              {generatedImage && generatedTool === 'poster' && posterTextPrompt.trim() && (
                <button type="button" onClick={() => void handleGeneratePoster({ refreshCopy: true })} disabled={loading || isRefining}
                  className="mt-3 self-start rounded-xl border border-brand-200 px-4 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50 disabled:opacity-50 dark:border-slate-600 dark:text-brand-300">
                  {language === 'km' ? 'បង្កើត Poster នេះឡើងវិញតាមសំណើ' : 'Redo this poster from my request'}
                </button>
              )}

              {loading && generatedImage && <p className="mt-3 text-sm text-brand-600" role="status">{language === 'km' ? 'កំពុងបង្កើតកំណែថ្មី… រូបមុននៅតែបង្ហាញ។' : 'Creating a new version… The previous image stays visible.'}</p>}


              {generatedImage && tiktokUser && (
                <div className="mt-6 rounded-xl border border-slate-200 bg-white p-4 text-sm dark:border-slate-600 dark:bg-slate-800">
                  <label htmlFor="photo-tiktok-mode" className="mb-2 block font-semibold text-slate-800 dark:text-slate-100">
                    {language === 'km' ? 'ជ្រើសរើសរបៀបផុសទៅ TikTok' : 'Choose how to send this photo to TikTok'}
                  </label>
                  <select id="photo-tiktok-mode" value={tiktokPhotoMode} disabled={tiktokPhotoMode === 'loading' || isPostingTikTok}
                    onChange={(event) => setTiktokPhotoMode(event.target.value as 'direct' | 'inbox')}
                    className="w-full rounded-lg border border-slate-300 bg-white p-2 text-slate-900 dark:border-slate-600 dark:bg-slate-700 dark:text-white">
                    {tiktokPhotoMode === 'loading' && <option value="loading">Loading...</option>}
                    <option value="direct">{language === 'km' ? 'ផុសផ្ទាល់ទៅគណនី TikTok' : 'Publish directly to my TikTok account'}</option>
                    <option value="inbox">{language === 'km' ? 'ផ្ញើជាសេចក្តីព្រាងទៅ TikTok' : 'Send a draft to TikTok'}</option>
                  </select>
                  {tiktokPhotoMode === 'inbox' && <p className="mt-2 text-slate-600 dark:text-slate-300">
                    {language === 'km' ? 'បន្ទាប់ពីផ្ញើ សូមបើក TikTok ដើម្បីពិនិត្យ និងចុចផុស។' : 'Open TikTok afterward to review the draft and finish posting.'}
                  </p>}
                </div>
              )}
              {generatedImage && tiktokUser && tiktokPhotoMode === 'direct' && (
                <div className="mt-6 space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-slate-800">
                  <p className="font-semibold">Direct Post to TikTok {tiktokCreator?.creator_nickname || tiktokCreator?.creator_username || ''}</p>
                  {tiktokCreatorError && <p role="alert" className="text-red-700">{tiktokCreatorError}</p>}
                  {tiktokCreator && <>
                    <label className="block font-semibold" htmlFor="photo-tiktok-privacy">Who can view this photo?</label>
                    <select id="photo-tiktok-privacy" value={tiktokPrivacy} onChange={(event) => setTiktokPrivacy(event.target.value)} className="w-full rounded-lg border bg-white p-2">
                      <option value="">Select visibility</option>
                      {tiktokCreator.privacy_level_options.map((option) => (
                        <option key={option} value={option} disabled={option === 'SELF_ONLY' && tiktokBrandedContent}>
                          {option === 'PUBLIC_TO_EVERYONE' ? 'Everyone' : option === 'MUTUAL_FOLLOW_FRIENDS' ? 'Friends' : option === 'FOLLOWER_OF_CREATOR' ? 'Followers' : 'Only me'}
                        </option>
                      ))}
                    </select>
                    <label className="flex items-center gap-2"><input type="checkbox" checked={tiktokAllowComment} disabled={tiktokCreator.comment_disabled === true} onChange={(event) => setTiktokAllowComment(event.target.checked)} />Allow comments</label>
                    <label className="flex items-center gap-2"><input type="checkbox" checked={tiktokCommercial} onChange={(event) => { setTiktokCommercial(event.target.checked); setTiktokOwnBrand(false); setTiktokBrandedContent(false); }} />This photo promotes a brand, product or service</label>
                    {tiktokCommercial && <div className="space-y-2 pl-5">
                      <label className="flex items-center gap-2"><input type="checkbox" checked={tiktokOwnBrand} onChange={(event) => setTiktokOwnBrand(event.target.checked)} />Your brand (Promotional content)</label>
                      <label className="flex items-center gap-2"><input type="checkbox" checked={tiktokBrandedContent} disabled={tiktokPrivacy === 'SELF_ONLY'} onChange={(event) => setTiktokBrandedContent(event.target.checked)} />Branded content (Paid partnership)</label>
                    </div>}
                    <label className="flex items-start gap-2 border-t pt-3"><input type="checkbox" checked={tiktokConsent} onChange={(event) => setTiktokConsent(event.target.checked)} />By posting, you agree to TikTok&apos;s {tiktokBrandedContent ? 'Branded Content Policy and ' : ''}Music Usage Confirmation.</label>
                  </>}
                </div>
              )}
              {generatedImage && (
                <div className="mt-6 flex gap-4">
                  {tiktokUser ? (
                    <button
                      onClick={handlePostToTikTokPhoto}
                      disabled={isPostingTikTok || tiktokPhotoMode === 'loading' || (tiktokPhotoMode === 'direct' && (!tiktokCreator || !tiktokPrivacy || !tiktokConsent || (tiktokCommercial && !tiktokOwnBrand && !tiktokBrandedContent) || (tiktokBrandedContent && tiktokPrivacy === 'SELF_ONLY')))}
                      className="flex-1 bg-black text-white font-bold py-4 rounded-2xl flex items-center justify-center gap-3 shadow-xl hover:bg-slate-900 transition-all disabled:opacity-50"
                    >
                      {isPostingTikTok ? <Loader2 size={20} className="animate-spin" /> : (
                        <svg viewBox="0 0 24 24" className="w-5 h-5 fill-white" xmlns="http://www.w3.org/2000/svg">
                          <path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.06 3.42-.01 6.83-.02 10.25-.17 4.14-4.23 7.25-8.26 6.5-3.94-.73-6.47-5.11-4.67-8.73 1.14-2.2 3.86-3.54 6.32-3.14.05 1.58 0 3.16 0 4.74-1.57-.14-3.29.35-4.23 1.71-.96 1.39-.64 3.55.75 4.53 1.38.97 3.56.64 4.53-.75.28-.38.39-.84.41-1.3.02-3.58 0-7.17.01-10.75 0-2.87 0-5.74 0-8.61z"/>
                        </svg>
                      )}
                      {tiktokPhotoMode === 'inbox'
                        ? (language === 'km' ? 'ផ្ញើរូបជាសេចក្តីព្រាង' : 'Send photo as draft')
                        : (language === 'km' ? 'ផុសរូបទៅ TikTok' : 'Publish photo to TikTok')} (@{tiktokUser.display_name || tiktokUser.username || tiktokUser.open_id})
                    </button>
                  ) : (
                    <button
                      onClick={handleTikTokAuth}
                      disabled={isAuthenticating}
                      className="flex-1 bg-brand-600 text-white font-bold py-4 rounded-2xl flex items-center justify-center gap-3 shadow-xl hover:bg-brand-700 transition-all disabled:opacity-50"
                    >
                      {isAuthenticating ? <Loader2 size={20} className="animate-spin" /> : (
                        <svg viewBox="0 0 24 24" className="w-5 h-5 fill-white" xmlns="http://www.w3.org/2000/svg">
                          <path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.06 3.42-.01 6.83-.02 10.25-.17 4.14-4.23 7.25-8.26 6.5-3.94-.73-6.47-5.11-4.67-8.73 1.14-2.2 3.86-3.54 6.32-3.14.05 1.58 0 3.16 0 4.74-1.57-.14-3.29.35-4.23 1.71-.96 1.39-.64 3.55.75 4.53 1.38.97 3.56.64 4.53-.75.28-.38.39-.84.41-1.3.02-3.58 0-7.17.01-10.75 0-2.87 0-5.74 0-8.61z"/>
                        </svg>
                      )}
                      {t('connectTiktok')}
                    </button>
                  )}
                  <button
                    onClick={handleScheduleThisImage}
                    disabled={isGeneratingScheduleCaption}
                    className="p-4 bg-brand-100 text-brand-700 rounded-2xl hover:bg-brand-200 transition-all border border-brand-200 disabled:opacity-50"
                    title="Schedule for later"
                  >
                    {isGeneratingScheduleCaption ? <Loader2 size={24} className="animate-spin" /> : <Calendar size={24} />}
                  </button>
                </div>
              )}
              {generatedImage && <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
                <button type="button" onClick={handleDownload} className="rounded-lg border border-slate-300 px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800">
                  {language === 'km' ? 'ទាញយករូបសម្រាប់ TikTok' : 'Download image for TikTok'}
                </button>
                <a href="https://www.tiktok.com/upload" target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-600 underline dark:text-brand-300">
                  {language === 'km' ? 'បើក TikTok ដើម្បីផុសដោយខ្លួនឯង' : 'Open TikTok to post manually'}
                </a>
              </div>}
            </div>
          </div>
        </div>
      </div>

      <HistoryPanel entries={imageHistory} onRestore={restoreImageHistory} onDelete={deleteImageHistory} />
    </div>
  );
};

export default PosterGen;
