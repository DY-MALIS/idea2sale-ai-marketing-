import { useEffect, useState } from 'react';
import { auth } from '../lib/firebase';
import { useLanguage } from '../contexts/LanguageContext';
import { BILLING_PLANS } from '../../shared/billingPlans.js';

type Category = 'text' | 'image' | 'video' | 'music';
type UsageEvent = { id: string; category: Category; units: number; source: string; createdAt: string; charged: boolean };
type BillingStatus = {
  enabled: boolean;
  planId: string;
  used: Partial<Record<Category, number>>;
  observed: Partial<Record<Category, number>>;
  history: UsageEvent[];
  currentPeriodStart: string;
  currentPeriodEnd: string;
  checkoutAvailable: boolean;
};

const categories: Category[] = ['text', 'image', 'video', 'music'];
const labels = {
  km: { text: 'AI អត្ថបទ/វិភាគ', image: 'រូបភាព', video: 'Video credits', music: 'បទចម្រៀង' },
  en: { text: 'AI text & analysis', image: 'Images', video: 'Video credits', music: 'Songs' },
};
const sourceLabels: Record<string, { km: string; en: string }> = {
  'video-khmer': { km: 'វីដេអូនិយាយខ្មែរ', en: 'Khmer narrated video' },
  'video-standard': { km: 'វីដេអូធម្មតា', en: 'Standard video' },
  'content-plan-video': { km: 'វីដេអូក្នុង Content Plan', en: 'Content Plan video' },
  'content-plan-image': { km: 'រូបភាពក្នុង Content Plan', en: 'Content Plan image' },
  imageGenerate: { km: 'បង្កើតរូបភាព ឬ poster', en: 'Image or poster generation' },
  musicGenerate: { km: 'បង្កើតបទចម្រៀង', en: 'Song generation' },
  copywriter: { km: 'សរសេរអត្ថបទ', en: 'Copywriter' },
  socialAgent: { km: 'AI Agent', en: 'AI Agent' },
  editContentPlan: { km: 'កែផែនការមាតិកា', en: 'Edit Content Plan' },
  adsStrategy: { km: 'យុទ្ធសាស្ត្រផ្សាយពាណិជ្ជកម្ម', en: 'Ads strategy' },
  adsCreative: { km: 'គំនិតផ្សាយពាណិជ្ជកម្ម', en: 'Ads creative' },
  adsScalingAdvice: { km: 'យោបល់ពង្រីកការផ្សាយ', en: 'Ads scaling advice' },
  productImageAnalyze: { km: 'វិភាគរូបផលិតផល', en: 'Product image analysis' },
  productResearch: { km: 'ស្រាវជ្រាវផលិតផល', en: 'Product research' },
  competitorTracker: { km: 'តាមដានគូប្រជែង', en: 'Competitor tracking' },
  brandSentiment: { km: 'វិភាគមតិអំពីម៉ាក', en: 'Brand sentiment' },
  extractBusinessIntro: { km: 'សង្ខេបព័ត៌មានអាជីវកម្ម', en: 'Business profile summary' },
  refreshBusinessKnowledge: { km: 'ធ្វើបច្ចុប្បន្នភាពព័ត៌មានអាជីវកម្ម', en: 'Refresh business knowledge' },
  extractContentPlan: { km: 'ទាញយកផែនការមាតិកា', en: 'Extract Content Plan' },
  facebookIntelligenceScan: { km: 'វិភាគ Facebook', en: 'Facebook analysis' },
  plannerAuto: { km: 'រៀបចំផែនការមាតិកា', en: 'Content planning' },
  schedulerTrain: { km: 'បង្រៀន Smart Scheduler', en: 'Scheduler training' },
  schedulerSuggest: { km: 'យោបល់ Smart Scheduler', en: 'Scheduler suggestions' },
  schedulerDraft: { km: 'សេចក្តីព្រាង Smart Scheduler', en: 'Scheduler draft' },
  videoCaption: { km: 'អត្ថបទសម្រាប់វីដេអូ', en: 'Video caption' },
  voiceAutomationCheck: { km: 'ពិនិត្យបញ្ជាសំឡេង', en: 'Voice automation check' },
};

const usageSourceLabel = (source: string, category: Category, km: boolean) =>
  sourceLabels[source]?.[km ? 'km' : 'en'] || String(source || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ') || labels[km ? 'km' : 'en'][category];

const planDescriptions = {
  free: { km: 'សាកល្បង AI អត្ថបទ និងរូបភាព', en: 'Try AI writing and images' },
  starter: { km: 'សម្រាប់អ្នកចាប់ផ្តើមបង្កើតមាតិកាជាប្រចាំ', en: 'For regular content creation' },
  pro: { km: 'សម្រាប់អាជីវកម្មដែលបង្កើតមាតិកាញឹកញាប់', en: 'For frequent business content' },
  business: { km: 'សម្រាប់ក្រុមការងារដែលត្រូវការចំនួនច្រើន', en: 'For higher-volume teams' },
};

const featureGroups = [
  {
    title: { km: 'ស្រាវជ្រាវ និងរៀបយុទ្ធសាស្ត្រ', en: 'Research and strategy' },
    items: [
      { km: 'AI Agent៖ សួរសំណួរ និងរៀបផែនការមាតិកា', en: 'AI Agent: ask questions and plan content', quota: 'text' },
      { km: 'Facebook Scanner៖ ស្កេនទំព័រ វិភាគអតិថិជន និងគូប្រជែង', en: 'Facebook Scanner: scan pages and analyze customers and competitors', quota: 'text' },
      { km: 'ស្រាវជ្រាវផលិតផល គូប្រជែង និងមតិអំពីម៉ាក', en: 'Research products, competitors, and brand sentiment', quota: 'text' },
      { km: 'Ads Manager៖ រៀបយុទ្ធសាស្ត្រ អត្ថបទផ្សាយ និងយោបល់បង្កើនលទ្ធផល', en: 'Ads Manager: strategy, ad copy, and scaling advice', quota: 'text' },
    ],
  },
  {
    title: { km: 'បង្កើតមាតិកា', en: 'Create content' },
    items: [
      { km: 'Copywriter៖ សរសេរ caption និងអត្ថបទផ្សព្វផ្សាយ', en: 'Copywriter: write captions and promotional copy', quota: 'text' },
      { km: 'Poster Studio៖ បង្កើតរូបភាព ឬផ្ទាំងផ្សព្វផ្សាយ', en: 'Poster Studio: generate images and posters', quota: 'image' },
      { km: 'Video Studio៖ បង្កើតវីដេអូខ្លី ឬវីដេអូនិយាយខ្មែរ', en: 'Video Studio: make short or Khmer narrated videos', quota: 'video' },
      { km: 'AI Song៖ បង្កើតបទចម្រៀងមានសំឡេងច្រៀង ឬភ្លេងសុទ្ធ', en: 'AI Song: make vocal songs or instrumentals', quota: 'music' },
    ],
  },
  {
    title: { km: 'កំណត់ពេល និងផ្សាយ', en: 'Schedule and publish' },
    items: [
      { km: 'Smart Scheduler៖ រៀបចំអត្ថបទ រូប ឬវីដេអូ ហើយកំណត់ថ្ងៃម៉ោងផុស', en: 'Smart Scheduler: prepare posts with text or media and set a publish time', quota: null },
      { km: 'Content Timeline៖ មើលកាលវិភាគ ស្ថានភាពផុស និងប្រវត្តិ', en: 'Content Timeline: view schedules, post status, and history', quota: null },
      { km: 'Content Plan៖ រៀបផែនការ និងបង្កើតរូប ឬវីដេអូតាមផែនការ', en: 'Content Plan: plan posts and generate scheduled images or videos', quota: 'mixed' },
      { km: 'ភ្ជាប់ និងផ្សាយទៅ Facebook, TikTok, YouTube និង Telegram', en: 'Connect and publish to Facebook, TikTok, YouTube, and Telegram', quota: null },
    ],
  },
  {
    title: { km: 'វិភាគ និងគ្រប់គ្រងអតិថិជន', en: 'Insights and customer management' },
    items: [
      { km: 'TikTok Analytics៖ មើលទិន្នន័យ និងលទ្ធផលមាតិកា', en: 'TikTok Analytics: review content and account performance', quota: null },
      { km: 'CRM និង Saved Leads៖ រក្សាទុកអតិថិជន និងអ្នកមានចំណាប់អារម្មណ៍', en: 'CRM and Saved Leads: organize customers and prospects', quota: null },
      { km: 'Telegram Automation៖ កំណត់ bot និងការឆ្លើយតប', en: 'Telegram Automation: configure bot and replies', quota: 'mixed' },
      { km: 'Business Profile និងប្រវត្តិមាតិកា៖ រក្សាទុកព័ត៌មានម៉ាក និងការងារ', en: 'Business Profile and content history: save brand details and past work', quota: null },
    ],
  },
] as const;

const quotaLabels = {
  km: { text: 'ប្រើ AI អត្ថបទ/វិភាគ', image: 'ប្រើចំនួនរូបភាព', video: 'ប្រើ video credits', music: 'ប្រើចំនួនបទចម្រៀង', mixed: 'ការបង្កើតដោយ AI ប្រើកូតាតាមប្រភេទ' },
  en: { text: 'Uses AI text & analysis', image: 'Uses image allowance', video: 'Uses video credits', music: 'Uses song allowance', mixed: 'AI generation uses its category allowance' },
};

export default function BillingPage() {
  const { language } = useLanguage();
  const km = language === 'km';
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [error, setError] = useState('');

  const downloadUsageReport = () => {
    if (!status) return;
    const csvCell = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;
    const rows = [
      ['Type', 'Date', 'Feature', 'Category', 'Activity', 'Counted toward limit', 'Limit'],
      ...categories.map((category) => [
        'Total', '', labels.en[category], category,
        status.observed?.[category] ?? status.used?.[category] ?? 0,
        status.used?.[category] || 0,
        status.enabled ? BILLING_PLANS[status.planId as keyof typeof BILLING_PLANS]?.limits[category] ?? 0 : '',
      ]),
      ...(status.history || []).map((event) => [
        'Activity', event.createdAt, usageSourceLabel(event.source, event.category, false), event.category,
        event.units, event.charged ? event.units : 0, '',
      ]),
    ];
    const csv = `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}`;
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `credit-usage-${status.currentPeriodStart.slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const user = auth.currentUser;
        if (!user) return;
        const token = await user.getIdToken();
        const response = await fetch('/api/config/check?action=billing-status', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!response.ok) throw new Error('Could not load subscription status.');
        const data = await response.json();
        if (active) setStatus(data);
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : 'Could not load subscription status.');
      }
    };
    void load();
    return () => { active = false; };
  }, []);

  return <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 text-slate-900 dark:text-slate-100">
    <header>
      <h1 className="text-3xl font-bold">{km ? 'កញ្ចប់ និងតម្លៃ' : 'Plans & Pricing'}</h1>
      <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
        {km ? 'តម្លៃគិតជា USD ក្នុងមួយខែ។ ចំនួនប្រើប្រាស់រាប់ការចាប់ផ្តើមសំណើ AI តាមគណនី។' : 'Prices are in USD per month. Limits count AI request starts per account.'}
      </p>
      <p className="mt-2 text-sm font-medium text-slate-700 dark:text-slate-200">
        {km ? 'វីដេអូខ្លីធម្មតា ១ (រហូតដល់ ៨ វិនាទី) ប្រើ ១ credit; វីដេអូនិយាយខ្មែរ ១ ប្រើ ២ credits។ វីដេអូវែងដែលភ្ជាប់ច្រើនឈុតប្រើ credits តាមចំនួនឈុត។' : 'One standard clip (up to 8 seconds) uses 1 credit; a Khmer narrated clip uses 2. Longer videos use credits for each generated clip.'}
      </p>
    </header>
    <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
      {km ? 'កញ្ចប់ខាងក្រោមជាតម្លៃដែលបានរៀបចំ។ ការទូទាត់អនឡាញ និងការដកប្រាក់ដោយស្វ័យប្រវត្តិមិនទាន់បើកទេ។' : 'The plans below are prepared prices. Online checkout and automatic charges are not available yet.'}
    </p>
    <section className="flex flex-col gap-3 rounded-xl border border-brand-200 bg-white p-4 shadow-sm dark:border-brand-800 dark:bg-slate-800 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h2 className="font-semibold">{km ? 'មានចម្ងល់អំពីកញ្ចប់ ឬការប្រើកម្មវិធី?' : 'Questions about a plan or the app?'}</h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{km ? 'សួរយើងផ្ទាល់តាម Telegram៖ @malis7171' : 'Ask us directly on Telegram: @malis7171'}</p>
      </div>
      <a href="https://t.me/malis7171" target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600">
        {km ? 'សួរតាម Telegram ↗' : 'Ask on Telegram ↗'}
      </a>
    </section>
    {error && <p role="alert" className="rounded-lg bg-red-50 p-4 text-sm text-red-700">{error}</p>}
    {status && <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
      <h2 className="text-lg font-semibold">{km ? 'ស្ថានភាពគណនី' : 'Your account'}</h2>
      <p className="mt-1 text-sm">{km ? 'កញ្ចប់' : 'Plan'}: <strong className="capitalize">{status.planId}</strong></p>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        {status.enabled ? (km ? 'ការកំណត់ចំនួនប្រើប្រាស់បានបើក' : 'Usage limits are active') : (km ? 'ការកំណត់ចំនួនប្រើប្រាស់មិនទាន់បើក' : 'Usage limits are not active yet')}
      </p>
      {status.enabled && <p className="mt-1 text-xs text-slate-500">{km ? 'រយៈពេលបច្ចុប្បន្នបញ្ចប់' : 'Current period ends'}: {new Date(status.currentPeriodEnd).toLocaleDateString(km ? 'km-KH' : 'en-US')}</p>}
      {status.enabled && <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {categories.map((category) => <div key={category} className="rounded-lg bg-slate-50 p-3 dark:bg-slate-900">
          <div className="text-xs text-slate-500">{labels[km ? 'km' : 'en'][category]}</div>
          <div className="font-semibold">{status.used?.[category] || 0} / {BILLING_PLANS[status.planId as keyof typeof BILLING_PLANS]?.limits[category] ?? 0}</div>
        </div>)}
      </div>}
    </section>}
    {status && <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800" aria-labelledby="credit-usage-report">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="credit-usage-report" className="text-lg font-semibold">{km ? 'របាយការណ៍ប្រើប្រាស់ credit' : 'Credit usage report'}</h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            {new Date(status.currentPeriodStart).toLocaleDateString(km ? 'km-KH' : 'en-US')} – {new Date(status.currentPeriodEnd).toLocaleDateString(km ? 'km-KH' : 'en-US')}
          </p>
        </div>
        <button type="button" onClick={downloadUsageReport} className="rounded-lg border border-brand-300 px-3 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50 dark:text-brand-300">
          {km ? 'ទាញយក CSV' : 'Download CSV'}
        </button>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {categories.map((category) => {
          const used = Number(status.used?.[category] || 0);
          const observed = Number(status.observed?.[category] ?? used);
          const limit = BILLING_PLANS[status.planId as keyof typeof BILLING_PLANS]?.limits[category] ?? 0;
          return <div key={category} className="rounded-lg bg-slate-50 p-3 dark:bg-slate-900">
            <p className="text-xs text-slate-500 dark:text-slate-400">{labels[km ? 'km' : 'en'][category]}</p>
            <p className="mt-1 text-lg font-semibold">{observed} <span className="text-xs font-normal">{km ? 'ដងបានប្រើ' : 'uses'}</span></p>
            <p className="text-xs text-slate-600 dark:text-slate-300">{status.enabled ? `${km ? 'ដកពីកូតា' : 'Counted'}: ${used} / ${limit} · ${km ? 'នៅសល់' : 'Remaining'}: ${Math.max(0, limit - used)}` : (km ? 'មិនកំណត់កូតា' : 'No active limit')}</p>
          </div>;
        })}
      </div>
      <h3 className="mt-6 font-semibold">{km ? 'ប្រវត្តិប្រើប្រាស់ថ្មីៗ' : 'Recent activity'}</h3>
      {(status.history || []).length ? <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[530px] text-left text-sm">
          <thead className="border-b border-slate-200 text-xs text-slate-500 dark:border-slate-700"><tr>
            <th className="py-2 pr-3 font-medium">{km ? 'ពេលវេលា' : 'Date'}</th>
            <th className="py-2 pr-3 font-medium">{km ? 'មុខងារ' : 'Feature'}</th>
            <th className="py-2 pr-3 font-medium">{km ? 'ប្រភេទ' : 'Category'}</th>
            <th className="py-2 text-right font-medium">{km ? 'បានប្រើ' : 'Used'}</th>
            <th className="py-2 text-right font-medium">{km ? 'ដកពីកូតា' : 'Counted'}</th>
          </tr></thead>
          <tbody>{(status.history || []).map((event) => <tr key={event.id} className="border-b border-slate-100 last:border-0 dark:border-slate-700">
            <td className="py-2 pr-3 whitespace-nowrap">{new Date(event.createdAt).toLocaleString(km ? 'km-KH' : 'en-US')}</td>
            <td className="py-2 pr-3">{usageSourceLabel(event.source, event.category, km)}</td>
            <td className="py-2 pr-3">{labels[km ? 'km' : 'en'][event.category]}</td>
            <td className="py-2 text-right font-semibold">{event.units}</td>
            <td className="py-2 text-right">{event.charged ? event.units : 0}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{km ? 'មិនទាន់មានកំណត់ត្រាលម្អិតក្នុងរយៈពេលនេះទេ។' : 'No detailed activity has been recorded for this period yet.'}</p>}
      <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
        {km ? 'ចំនួនសរុបអាចរួមការប្រើប្រាស់មុនពេលចាប់ផ្តើមកត់ត្រាលម្អិត។ តារាងបង្ហាញតែ ១០០ ប្រតិបត្តិការចុងក្រោយ។ មុខងារដែលមិនដកកូតា មិនបង្ហាញនៅទីនេះទេ។' : 'Totals may include usage from before detailed tracking began. The table shows the latest 100 charges. Features without a quota charge are not listed.'}
      </p>
      {!status.enabled && <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">{km ? 'ការកំណត់កូតាមិនទាន់បើក។ កម្មវិធីកត់ត្រាការប្រើប្រាស់ ប៉ុន្តែមិនបិទការបង្កើតពេលលើសកូតាទេ។' : 'Limits are off. Usage is recorded, but generation is not blocked when a plan allowance is exceeded.'}</p>}
    </section>}
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      {Object.entries(BILLING_PLANS).map(([id, plan]) => <section key={id} className={`rounded-xl border bg-white p-5 shadow-sm dark:bg-slate-800 ${id === 'pro' ? 'border-brand-400 dark:border-brand-500' : 'border-slate-200 dark:border-slate-700'}`}>
        <h2 className="text-xl font-bold capitalize">{id}</h2>
        <p className="mt-1 min-h-10 text-sm text-slate-600 dark:text-slate-300">{planDescriptions[id as keyof typeof planDescriptions][km ? 'km' : 'en']}</p>
        <p className="mt-3 text-3xl font-bold">${plan.priceUsd}<span className="text-sm font-normal text-slate-500">/{km ? 'ខែ' : 'month'}</span></p>
        <ul className="mt-5 space-y-2 text-sm">
          {categories.map((category) => <li key={category} className="flex justify-between gap-3"><span>{labels[km ? 'km' : 'en'][category]}</span><strong>{plan.limits[category]}</strong></li>)}
        </ul>
        {plan.limits.video > 0 && <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
          {km ? `រហូតដល់ ${plan.limits.video} ឈុតធម្មតា ឬ ${plan.limits.video / 2} ឈុតនិយាយខ្មែរ (៨ វិនាទី/ឈុត)` : `Up to ${plan.limits.video} standard or ${plan.limits.video / 2} Khmer narrated clips (8 seconds each)`}
        </p>}
        <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300">
          {id === 'free'
            ? (km ? 'អាចសាកល្បង AI Agent, caption និងរូបភាព។ មិនរួមបញ្ចូលវីដេអូ ឬបទចម្រៀង។' : 'Try AI Agent, captions, and images. Videos and songs are not included.')
            : (km ? 'អាចប្រើ AI Agent, caption, រូប/poster, វីដេអូ និងបទចម្រៀង តាមចំនួនខាងលើ។' : 'Use AI Agent, captions, images/posters, videos, and songs within the listed limits.')}
        </p>
        <a href="#included-features" className="mt-3 inline-block text-xs font-semibold text-brand-700 underline-offset-2 hover:underline dark:text-brand-300">
          {km ? 'មើលមុខងារទាំងអស់ ↓' : 'See all app features ↓'}
        </a>
      </section>)}
    </div>
    <section aria-labelledby="included-features" className="space-y-4">
      <div>
        <h2 id="included-features" className="text-xl font-bold">{km ? 'អ្វីដែលអាចធ្វើបានក្នុងកម្មវិធី' : 'What you can do in the app'}</h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{km ? 'កញ្ចប់ខុសគ្នាតាមចំនួនប្រើប្រាស់ខាងលើ។ មុខងារដែលត្រូវបង្កើតដោយ AI ប្រើចំនួនក្នុងប្រភេទរបស់វា។' : 'Plans differ by the allowances above. AI generation uses the allowance for its category.'}</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {featureGroups.map((group) => <article key={group.title.en} className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
          <h3 className="font-semibold text-brand-700 dark:text-brand-300">{group.title[km ? 'km' : 'en']}</h3>
          <ul className="mt-4 space-y-3">
            {group.items.map((item) => <li key={item.en} className="border-t border-slate-100 pt-3 first:border-t-0 first:pt-0 dark:border-slate-700">
              <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-200">{item[km ? 'km' : 'en']}</p>
              {item.quota && <p className="mt-1 text-xs font-medium text-brand-700 dark:text-brand-300">{quotaLabels[km ? 'km' : 'en'][item.quota]}</p>}
            </li>)}
          </ul>
        </article>)}
      </div>
      <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
        {km ? 'ការភ្ជាប់ ឬផ្សាយទៅ Facebook, TikTok, YouTube និង Telegram អាស្រ័យលើសិទ្ធិគណនី និងការអនុម័តពីសេវានីមួយៗ។ Ads Manager មិនបង់ថ្លៃផ្សាយពាណិជ្ជកម្មជំនួសអ្នកទេ។' : 'Connecting or publishing to Facebook, TikTok, YouTube, and Telegram depends on your account access and each platform’s approval. Ads Manager does not pay ad spend for you.'}
      </p>
    </section>
    <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
      <h2 className="text-lg font-semibold">{km ? 'របៀបរាប់ចំនួនប្រើប្រាស់' : 'How usage is counted'}</h2>
      <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-slate-700 dark:text-slate-300">
        <li>{km ? 'រូបភាព៖ ចាប់ផ្តើមបង្កើតរូប ១ ដង រាប់ ១ រូប។ រូបក្នុង Content Plan ក៏រាប់ដូចគ្នា។ រូបជំនួយសម្រាប់វីដេអូនិយាយខ្មែររួមក្នុង video credits មិនដកចំនួនរូបភាពបន្ថែមទេ។' : 'Images: one generation start counts as one image, including Content Plan images. A helper image made for a Khmer video is included in its video credits.'}</li>
        <li>{km ? 'បទចម្រៀង៖ ចាប់ផ្តើមបង្កើត ១ ដង រាប់ ១ បទ ទាំងបទមានសំឡេងច្រៀង និងបទភ្លេងសុទ្ធ។ ក៏មានកំណត់ ៣ ដងក្នុងមួយម៉ោង និង ១០ ដងក្នុងមួយថ្ងៃ។' : 'Songs: one generation start counts as one song, whether vocal or instrumental. A separate safety limit allows 3 starts per hour and 10 per day.'}</li>
        <li>{km ? 'AI អត្ថបទ/វិភាគ៖ បញ្ជាឱ្យ AI សរសេរ caption ឆ្លើយសំណួរក្នុង AI Agent បង្កើតផែនការមាតិកា ឬវិភាគអាជីវកម្មមួយដង រាប់ ១ ការប្រើ។ រូបភាព វីដេអូ និងបទចម្រៀងរាប់ក្នុងជួរផ្សេង។ Live Voice និងសេវាសំឡេងផ្សេងៗមិនទាន់រួមក្នុងកញ្ចប់នេះទេ។' : 'AI text & analysis: one start for a caption, AI Agent response, content plan, or business analysis counts as one use. Images, videos, and songs have separate allowances. Live Voice and other audio services are not yet included.'}</li>
        <li>{km ? 'ចំនួនប្រើប្រាស់កំណត់តាមរយៈពេលជាវរបស់គណនី។ ពេលអស់ នឹងមិនអាចចាប់ផ្តើមសំណើថ្មីក្នុងប្រភេទនោះបាន រហូតដល់រយៈពេលថ្មី ឬកញ្ចប់ត្រូវបានកែ។ ចំនួននៅសល់មិនបូកបន្តទៅខែក្រោយទេ។' : 'Limits follow the account billing period. When a category runs out, new starts in that category are blocked until renewal or a plan change. Unused allowance does not roll over.'}</li>
      </ul>
      <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">{km ? 'ចំនួនរាប់នៅពេលចាប់ផ្តើមសំណើ។ ប្រសិនបើអ្នកផ្តល់សេវាបរាជ័យ ការរាប់មិនទាន់មានការសងវិញដោយស្វ័យប្រវត្តិទេ។' : 'Usage is reserved when a request starts. Failed provider requests are not automatically credited back yet.'}</p>
    </section>
  </main>;
}
