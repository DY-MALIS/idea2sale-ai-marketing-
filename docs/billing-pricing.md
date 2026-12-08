# Monthly pricing and billing readiness

Prepared on 2026-12-02. These are **proposed USD list prices**. The Plans & Pricing screen displays them, but checkout and automatic recurring charges are not connected. `BILLING_ENFORCEMENT_ENABLED` defaults to off. Do not enable it in production until the payment, renewal, cancellation, refund, and remaining paid-feature metering work below is complete.

| Plan | USD/month | AI text & analysis uses | Images | Video credits | Up to standard / Khmer narrated videos | Songs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Free | $0 | 10 | 2 | 0 | 0 / 0 | 0 |
| Starter | $19 | 60 | 25 | 20 | 20 / 10 | 5 |
| Pro | $49 | 180 | 80 | 50 | 50 / 25 | 20 |
| Business | $99 | 350 | 180 | 100 | 100 / 50 | 50 |

The server catalog is [`shared/billingPlans.js`](../shared/billingPlans.js). Counts are per account and subscription period. One standard clip of up to 8 seconds uses 1 credit; a Khmer narrated/presenter clip uses 2 credits. Longer videos assembled from several clips use credits for every generated clip. Mixed use draws from the same balance. The reserved count represents a generation/request start; a provider failure may still have a cost, so automatic refunds require verified provider usage data. Existing hourly abuse limits remain separate.

An image generation start counts as one image, including an automated Content Plan image. An avatar/reference image created inside a Khmer video start is covered by that video's 2 credits rather than the separate image allowance. A song start counts as one song whether it has vocals or is instrumental. Song generation also retains its existing safety caps of 3 starts per hour and 10 per day. One AI text/analysis action (for example a caption, AI Agent message, content plan, or business analysis) counts as one use. Images, videos, and songs have separate allowances. Live Voice, direct TTS/transcription, and other unmetered paid paths are outside this catalog until their costs and limits are implemented. Limits reset for each subscription period; unused allowance does not roll over. Once a category is exhausted, the server blocks further starts in that category with HTTP 402 while enforcement is enabled.

## Cost basis

- The app's 720p video ceiling is **$0.80 per start**, including an auxiliary reserve. The standard Veo 3.1 Lite model is [listed at $0.03/second without audio](https://openrouter.ai/google/veo-3.1-lite-20260331); [`shared/videoCost.js`](../shared/videoCost.js) estimates an 8-second standard start at **$0.29** including preparation. The Khmer Seedance path is estimated at $0.0756/second plus $0.15, or **$0.7548** for 8 seconds. At 2 credits per Khmer video, the costliest permitted all-Khmer mix is reserved below.
- The default Seedream 5.0 Pro image model [lists $0.045 per output or $0.09 for high-resolution output](https://openrouter.ai/bytedance-seed/seedream-5-0-pro). The app's fallback Seedream 4.5 [lists $0.04/image](https://openrouter.ai/bytedance-seed/seedream-4.5). The planning reserve uses $0.09/image.
- Lyria 3 Pro Preview [lists $0.08/song](https://openrouter.ai/google/lyria-3-pro-preview/pricing).
- AI text cost varies by model, input length, output length, retries, web search, and how many model calls an action makes. For orientation, Gemini 3.8 Flash [lists $0.75 per million input tokens and $3.75 per million output tokens](https://openrouter.ai/google/gemini-3.8-flash). The table below reserves **$0.05 per AI request** as a planning assumption, not a hard maximum. Provider invoices must be checked before publishing final prices.

| Plan | Revenue | Video reserve | Image reserve | Song reserve | AI reserve | Total variable reserve | Remainder before other costs | Reserve margin |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Free | $0.00 | $0.00 | $0.18 | $0.00 | $0.50 | $0.68 | **-$0.68** | — |
| Starter | $19.00 | $7.55 | $2.25 | $0.40 | $3.00 | $13.20 | **$5.80** | 30.5% |
| Pro | $49.00 | $18.87 | $7.20 | $1.60 | $9.00 | $36.67 | **$12.33** | 25.2% |
| Business | $99.00 | $37.74 | $16.20 | $4.00 | $17.50 | $75.44 | **$23.56** | 23.8% |

This is a **full-use, all-Khmer-video scenario** for each package, with a $0.05 reserve per AI text/analysis use and high-resolution image pricing. For example, Starter costs $7.55 video + $2.25 image + $0.40 song + $3.00 AI = $13.20; $19 - $13.20 = $5.80. The Free tier consumes an estimated $0.68 per account that uses both images and all 10 AI text actions.

The remainder is **not net profit**. Subtract Vercel, Firebase, Cloudflare R2, ImageKit, email, payment processing, taxes, support, refunds, retries above the estimate, and Live Voice minutes. Research and scan calls may cost much more than the $0.05 AI-action assumption. Because those charges and actual customer usage are unknown, net profit cannot yet be stated. At full allowance use, other costs must stay below $5.80, $12.33, and $23.56 per paid account respectively just to avoid a loss. Before launch, compare a representative month of actual provider usage and hosting invoices against these assumptions, then adjust allowances or prices.

## What is implemented

- The server can read an active subscription, expose the signed-in account's plan and usage, and reserve a monthly allowance transactionally. It rejects over-limit starts with HTTP 402. Client writes to subscription and usage collections are denied by Firestore rules.
- Direct AI text actions, image generation, video generation, and song starts have checks. Scheduled Content Plan image/video starts have checks. Khmer video paths reserve 2 credits, standard video paths 1. Video request IDs and Content Plan IDs avoid reserving twice for the same start.
- An operator can stage a manual subscription record with `npm run set-subscription -- <email-or-uid> <starter|pro|business> <start-ISO> <end-ISO>` and add `--apply` only after payment is independently verified. This script does not collect or verify payment and does not renew automatically.

## Before charging customers

1. Choose a payment provider, create the merchant account, and add server-side checkout plus verified webhook handling. Only a verified paid event should activate a subscription; failed, canceled, refunded, and expired payments must change access. Never trust a client-provided plan or payment status.
   For a Cambodia-registered business, [ABA PayWay's developer suite](https://developer.payway.com.kh/) is a candidate; its [scheduled payment documentation](https://developer.payway.com.kh/schedule-payment-2038907m0) describes merchant-initiated recurring charges. Merchant onboarding, fees, supported payment methods for recurring charges, and credentials still need confirmation with ABA. [Stripe's supported-country list](https://stripe.com/global) does not list Cambodia for direct merchant onboarding.
2. Meter or disable all other paid AI paths before enabling the gate: Live Voice duration, TTS, speech transcription, document generation, media processing/storage, and any other provider calls outside the covered actions. Add provider cost reconciliation and a clear policy for failed generations.
3. Exercise sign-up, checkout, renewal, cancellation, expiry, webhook retry, duplicate webhook, quota boundary, and recovery scenarios in a test environment. Publish billing terms, tax handling, refund policy, and support contact.
4. Deploy `firestore.rules` with the billing collections. Set `BILLING_ENFORCEMENT_ENABLED=true` only after the entire flow is verified. Until then the UI truthfully says checkout is unavailable and existing access remains unchanged.
