import React from 'react';
import { useLanguage } from '../contexts/LanguageContext';

interface Lesson {
  id: string;
  number: string;
  title: string;
  desc: string;
  steps: React.ReactNode[];
  tip?: React.ReactNode;
}

interface Category {
  label: string;
  lessons: Lesson[];
}

const CATEGORIES: Category[] = [
  {
    label: 'ចាប់ផ្តើម',
    lessons: [
      {
        id: 'first-login',
        number: 'មេរៀនទី ០',
        title: 'ចូលប្រើលើកដំបូង',
        desc: 'ត្រូវការតែគណនី Google មួយប៉ុណ្ណោះ គ្មានការដំឡើងអ្វីទេ។',
        steps: [
          <>បើក <b>aime.angkorgate.ai/app</b> ក្នុង browser</>,
          <>ចុចប៊ូតុងភាសាខាងស្តាំលើ ជ្រើស <b>ភាសាខ្មែរ</b></>,
          <>ចុច <b>បន្តជាមួយ Google</b> (អ្នកថ្មី៖ បង្កើតគណនីតាម Google ដោយស្វ័យប្រវត្តិ)</>,
          <>ជ្រើសគណនី Google ហើយអនុញ្ញាត — ចូលប្រើភ្លាមៗ</>,
        ],
      },
      {
        id: 'business-profile',
        number: 'មេរៀនទី ១ · ធ្វើមុនគេ',
        title: 'ព័ត៌មានអាជីវកម្ម',
        desc: 'AI ប្រើព័ត៌មាននេះសរសេរឲ្យត្រូវនឹងម៉ាករបស់អ្នក — គ្រប់ឧបករណ៍ទាំងអស់អានពីទីនេះ។',
        steps: [
          <>ចុច <b>⚙ ព័ត៌មានអាជីវកម្ម</b> ខាងស្តាំលើ</>,
          <>បំពេញឈ្មោះ ប្រភេទ និងពិពណ៌នាអាជីវកម្ម (ប្រភេទណាក៏បាន មិនចាំបាច់ហាង/កាហ្វេប៉ុណ្ណោះទេ)</>,
          <>បំពេញផលិតផល អ្នកទិញគោលដៅ ទីក្រុង និងរបៀបនិយាយរបស់ម៉ាក</>,
          <>ដាក់តំណ Website/Facebook Page ឬ Upload ឯកសារណែនាំក្រុមហ៊ុន ដើម្បីឲ្យ AI អានដោយស្វ័យប្រវត្តិ</>,
          <>ចុច <b>រក្សាទុកព័ត៌មាន</b></>,
        ],
        tip: <>កំណត់ Telegram bot ត្រង់នេះផងដែរ (ឈ្មោះ bot + Token ពី @BotFather) ដើម្បីឲ្យ CRM និងការផុសស្វ័យប្រវត្តិដំណើរការ។</>,
      },
    ],
  },
  {
    label: 'ការស្រាវជ្រាវ និងយុទ្ធសាស្ត្រ',
    lessons: [
      {
        id: 'ai-agent',
        number: 'មេរៀនទី ២',
        title: 'AI Agent',
        desc: 'ជំនួយការ AI ដែលអ្នកអាចជជែក សួរ និងឲ្យជួយបង្កើតមាតិកា។ មានមុខងារ ៤ ក្រុម៖ ជជែកទូទៅ, ស្គាល់អាជីវកម្មរបស់អ្នក, បង្កើតមាតិកា, និងសំឡេង (Live Voice)។',
        steps: [
          <>ចុច <b>AI Agent</b> នៅម៉ឺនុយខាងឆ្វេង</>,
          <>សរសេរក្នុងប្រអប់ «តើអ្នកចង់សួរ ឬឲ្យ Agent ធ្វើអ្វី?» ហើយចុច Enter</>,
          <>ចុច ភ្ជាប់រូបភាព ឬ សន្ទនាសំឡេង បើចាំបាច់</>,
          <>ឧទាហរណ៍៖ «រៀបផែនការមាតិកា ៧ ថ្ងៃសម្រាប់ Facebook» ឬ «ធ្វើផែនការមាតិកាមួយខែជា Excel»</>,
        ],
      },
      {
        id: 'content-plan',
        number: 'មេរៀនទី ៣',
        title: 'ផែនការមាតិកា (Content Plan) ស្វ័យប្រវត្តិ',
        desc: 'លើសពីសរសេរគំនិតប្រចាំថ្ងៃ — AI Agent អាចបង្កើតរូបភាព/វីដេអូ ហើយផុសវាឲ្យទៅបណ្តាញដែលបានភ្ជាប់ដោយស្វ័យប្រវត្តិ តាមកាលវិភាគ។',
        steps: [
          <>ប្រាប់ AI Agent ឧ. «ធ្វើផែនការមាតិកាមួយខែ» — AI សរសេរគំនិតប្រចាំថ្ងៃ (hook, caption, CTA, គំនិតរូបភាព/វីដេអូ)</>,
          <>អានលទ្ធផល ស្នើកែបើចង់ ហើយចុច <b>រក្សាទុកទៅគណនី</b> ដើម្បីដំណើរការស្វ័យប្រវត្តិ</>,
          <>ប្រព័ន្ធផលិតរូបភាព/វីដេអូ និងផុសទៅបណ្តាញដែលបានភ្ជាប់ដោយស្វ័យប្រវត្តិ តាមកាលវិភាគដែលបានកំណត់</>,
          <>អាចចូលមកកែ ឬបញ្ឈប់ធាតុណាមួយបានគ្រប់ពេល ដោយសួរ AI Agent ដោយផ្ទាល់</>,
        ],
        tip: <>ប្រសិនបើ video credit ប្រើអស់ក្នុងខែនោះ ប្រព័ន្ធនឹងព្យួរធាតុវីដេអូដែលនៅសល់ទុក ហើយបន្តផលិតនៅពេលកូតាចាប់ផ្តើមខែថ្មី — មិនបាត់បង់ទេ។</>,
      },
      {
        id: 'social-scanner',
        number: 'មេរៀនទី ៤',
        title: 'ស្គេនបណ្តាញសង្គម',
        desc: 'ស្កេនទំព័រ Facebook វិភាគអតិថិជនគោលដៅ និងគូប្រជែង។',
        steps: [
          <>ចុច <b>ស្គេនបណ្តាញសង្គម</b></>,
          <>សរសេរគោលដៅស្រាវជ្រាវ ឧ. «គូប្រកួត skincare Cambodia»</>,
          <>ចុច <b>ចាប់ផ្តើមស្គេន និងធ្វើផែនការ</b></>,
          <>អានលទ្ធផល ហើយចុច <b>រក្សាទុកទៅ CRM</b></>,
        ],
      },
    ],
  },
  {
    label: 'ស្ទូឌីយោច្នៃប្រឌិត',
    lessons: [
      {
        id: 'copywriter',
        number: 'មេរៀនទី ៥',
        title: 'អ្នកសរសេរអត្ថបទ AI',
        desc: 'សរសេរ caption ទំព័រលក់ ស្គ្រីបវីដេអូ ឬពាក្យគន្លឹះ SEO។',
        steps: [
          <>ចុច <b>អ្នកសរសេរអត្ថបទ AI</b></>,
          <>ជ្រើសប្រភេទមាតិកា</>,
          <>សរសេរគោលដៅយុទ្ធនាការ ឧ. «បើកហាងកាហ្វេថ្មី បញ្ចុះ ២០%»</>,
          <>ចុច <b>Generate</b> ហើយចម្លងលទ្ធផលទៅប្រើ</>,
        ],
      },
      {
        id: 'poster-image',
        number: 'មេរៀនទី ៦',
        title: 'ប័ណ្ណប្រកាស និងរូបភាព',
        desc: 'បង្កើត Poster និងរូបភាពផ្សព្វផ្សាយពីគំនិតអត្ថបទ ឬរូបផលិតផលផ្ទាល់ខ្លួន។',
        steps: [
          <>ចុច <b>ការបង្កើតប័ណ្ណប្រកាស និងរូបភាព</b></>,
          <>ប្រាប់ AI ថាចង់បាន Poster អំពីអ្វី — ឬ upload រូបផលិតផលផ្ទាល់ខ្លួនជាគ្រឹះ</>,
          <>ជ្រើសប្លង់ និងសមាមាត្ររូបភាព</>,
          <>ចុច <b>បង្កើតរូបភាព</b> — ចង់កែ ចុច <b>កែរូប</b> ហើយប្រាប់ថាចង់ប្តូរអ្វី</>,
        ],
      },
      {
        id: 'video-voice',
        number: 'មេរៀនទី ៧',
        title: 'វីដេអូ និងសំឡេង AI',
        desc: 'បង្កើតវីដេអូខ្លី មានសំឡេងនិយាយខ្មែរបាន។',
        steps: [
          <>ចុច <b>វីដេអូ និងសំឡេង AI</b></>,
          <>ជ្រើសអ្វីដែលផ្សព្វផ្សាយ និងរចនាប័ទ្ម ចុច <b>បង្កើត Prompt</b></>,
          <>ជ្រើសស្ទីល សមាមាត្រ (9:16 សម្រាប់ TikTok) និងរយៈពេល</>,
          <>បើកសំឡេងខ្មែរ បើចង់មានសំឡេងនិយាយ</>,
          <>ចុច <b>បង្កើតវីដេអូ</b> ហើយរង់ចាំ</>,
        ],
        tip: <>វីដេអូធម្មតា = ១ credit, វីដេអូនិយាយខ្មែរ = ២ credit ក្នុងមួយដង។</>,
      },
      {
        id: 'song',
        number: 'មេរៀនទី ៨',
        title: 'បទចម្រៀង AI',
        desc: 'បង្កើតបទចម្រៀង ឬតន្ត្រីសុទ្ធសម្រាប់ផ្សព្វផ្សាយ។',
        steps: [
          <>ចុច <b>បទចម្រៀង AI</b></>,
          <>ជ្រើសស្ទីលភ្លេង ភាសា និងសំឡេងអ្នកច្រៀង</>,
          <>សរសេរប្រធានបទ និងអារម្មណ៍</>,
          <>ចុច <b>បង្កើតបទចម្រៀង</b> ហើយទាញយក MP3</>,
        ],
      },
    ],
  },
  {
    label: 'ការលូតលាស់ និងស្វ័យប្រវត្តិកម្ម',
    lessons: [
      {
        id: 'scheduler',
        number: 'មេរៀនទី ៩',
        title: 'កាលវិភាគវៃឆ្លាត',
        desc: 'កំណត់ពេលផុសទៅបណ្តាញច្រើនក្នុងពេលតែមួយ — TikTok, Facebook, Telegram, YouTube។',
        steps: [
          <>ចុច <b>កំណត់កាលវិភាគ</b></>,
          <>សរសេរអត្ថបទក្នុងសេចក្តីព្រាងមាតិកា</>,
          <>ជ្រើសវេទិកា (TikTok/Facebook/Telegram/YouTube) ថ្ងៃ និងម៉ោង</>,
          <>ជ្រើសរូបភាព ឬវីដេអូ (អតិបរមា 48 MB)</>,
          <>ពិនិត្យ ហើយចុច <b>កំណត់កាលវិភាគ</b></>,
        ],
        tip: <>YouTube៖ លើកដំបូងត្រូវ <b>ភ្ជាប់គណនី YouTube</b> ជាមុន ហើយជ្រើសកម្រិតឯកជន Public/Unlisted/Private មុនផុសរាល់ដង។</>,
      },
      {
        id: 'ads',
        number: 'មេរៀនទី ១០',
        title: 'ការផ្សាយពាណិជ្ជកម្ម',
        desc: 'ឲ្យ AI រៀបយុទ្ធសាស្ត្រផ្សាយ គោលដៅទស្សនិកជន និងថវិកាណែនាំ។',
        steps: [
          <>ចុច <b>អ្នកគ្រប់គ្រងការផ្សាយពាណិជ្ជកម្ម</b></>,
          <>បញ្ចូលផលិតផល ឬស្កេនរូបផលិតផល</>,
          <>ចុច <b>បង្កើតយុទ្ធសាស្ត្រ</b></>,
          <>ចុច <b>ទទួលការណែនាំពង្រីក</b> នៅពេលយុទ្ធនាការកំពុងដំណើរការល្អ</>,
        ],
      },
      {
        id: 'tiktok-analytics',
        number: 'មេរៀនទី ១១',
        title: 'ការវិភាគ TikTok',
        desc: 'មើលស្ថិតិគណនី TikTok និងឆានែល Telegram។',
        steps: [
          <>ចុច <b>ការវិភាគ TikTok</b></>,
          <>ភ្ជាប់គណនី TikTok</>,
          <>មើលអ្នកតាមដាន ការចូលចិត្ត និងវីដេអូថ្មីៗ</>,
        ],
      },
      {
        id: 'crm',
        number: 'មេរៀនទី ១២',
        title: 'CRM និងអតិថិជនសក្តានុពល',
        desc: 'មើលអ្នកដែលផ្ញើសារ Comment ឬ React នៅ Telegram ទាំងអស់ក្នុងប្រអប់តែមួយ។',
        steps: [
          <>ភ្ជាប់ Telegram bot ក្នុងព័ត៌មានអាជីវកម្មជាមុន (មេរៀនទី ១)</>,
          <>ចុច <b>CRM និងអតិថិជនសក្តានុពល</b></>,
          <>មើលប្រអប់សារចូល និងស្លាកស្វ័យប្រវត្តិ</>,
          <>ជ្រើសការសន្ទនា ឬស្វែងរកតាមឈ្មោះ</>,
        ],
      },
      {
        id: 'saved-leads',
        number: 'មេរៀនទី ១៣',
        title: 'អតិថិជន និងគូប្រជែង',
        desc: 'ក្រុមហ៊ុនដែលបានរក្សាទុកពីការស្គេន (មេរៀនទី ៤)។',
        steps: [
          <>ចុច <b>អតិថិជន និងគូប្រជែង</b></>,
          <>ប្តូររវាងផ្ទាំងអតិថិជន និងដៃគូប្រកួតប្រជែង</>,
          <>ចុច <b>កំណត់ថាបានទាក់ទងហើយ</b> ពេលទាក់ទងរួច</>,
          <>ចុច <b>មើលប្រភព</b> ដើម្បីបើកទំព័រដើម</>,
        ],
      },
      {
        id: 'automation',
        number: 'មេរៀនទី ១៤',
        title: 'ស្វ័យប្រវត្តិកម្មបណ្តាញសង្គម',
        desc: 'កំណត់ច្បាប់ឲ្យ bot ឆ្លើយតបដោយស្វ័យប្រវត្តិ។',
        steps: [
          <>ចុច <b>ស្វ័យប្រវត្តិកម្មបណ្តាញសង្គម</b></>,
          <>ជ្រើសពាក្យ ឧ. ប្រសិនបើមតិយោបល់មាន «តម្លៃ»</>,
          <>សរសេរចម្លើយដែលចង់ឲ្យ bot ឆ្លើយ</>,
          <>ចុច <b>បន្ថែមច្បាប់</b></>,
        ],
      },
    ],
  },
];

const PRICING_ROWS = [
  { plan: 'Free', price: '$0', text: 10, image: 2, video: 0, song: 0 },
  { plan: 'Starter', price: '$19', text: 60, image: 25, video: 20, song: 5 },
  { plan: 'Pro', price: '$49', text: 180, image: 80, video: 50, song: 20 },
  { plan: 'Business', price: '$99', text: 350, image: 180, video: 100, song: 50 },
];

const StepList: React.FC<{ steps: React.ReactNode[] }> = ({ steps }) => (
  <ol className="space-y-2.5">
    {steps.map((step, index) => (
      <li key={index} className="flex items-start gap-3">
        <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-100 text-xs font-bold text-brand-700 dark:bg-slate-700 dark:text-brand-300">
          {index + 1}
        </span>
        <span className="text-sm leading-relaxed text-slate-700 dark:text-slate-200">{step}</span>
      </li>
    ))}
  </ol>
);

const LessonCard: React.FC<{ lesson: Lesson }> = ({ lesson }) => (
  <article id={lesson.id} className="scroll-mt-24 rounded-2xl border border-brand-100 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800">
    <p className="mb-1 text-[11px] font-bold uppercase tracking-[0.14em] text-brand-500">{lesson.number}</p>
    <h3 className="mb-2 text-lg font-bold text-brand-700 dark:text-brand-300">{lesson.title}</h3>
    <p className="mb-4 text-sm text-slate-500 dark:text-slate-400">{lesson.desc}</p>
    <StepList steps={lesson.steps} />
    {lesson.tip && (
      <p className="mt-4 rounded-xl bg-brand-50 px-4 py-2.5 text-xs leading-relaxed text-brand-700 dark:bg-slate-700/60 dark:text-brand-200">
        <b>គន្លឹះ៖</b> {lesson.tip}
      </p>
    )}
  </article>
);

const HelpGuide: React.FC = () => {
  const { language } = useLanguage();

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-2xl font-display font-bold text-brand-700 dark:text-brand-400">
          {language === 'km' ? 'មេរៀនប្រើ AIME' : 'How to use AIME'}
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {language === 'km'
            ? 'ពីការចូលប្រើលើកដំបូង រហូតដល់គ្រប់ឧបករណ៍ក្នុងម៉ឺនុយ — ជ្រើសប្រធានបទខាងក្រោម ឬរំកិលចុះអាន។'
            : 'This full guide is currently written in Khmer. Jump to any topic below or scroll to read everything.'}
        </p>
      </div>

      <nav className="flex flex-wrap gap-2" aria-label="មាតិកាមេរៀន">
        {CATEGORIES.flatMap((category) => category.lessons).map((lesson) => (
          <a
            key={lesson.id}
            href={`#${lesson.id}`}
            className="rounded-full border border-brand-100 bg-brand-50 px-3 py-1.5 text-xs font-semibold text-brand-700 transition-colors hover:bg-brand-100 dark:border-slate-700 dark:bg-slate-800 dark:text-brand-300 dark:hover:bg-slate-700"
          >
            {lesson.title}
          </a>
        ))}
        <a
          href="#pricing"
          className="rounded-full border border-brand-100 bg-brand-50 px-3 py-1.5 text-xs font-semibold text-brand-700 transition-colors hover:bg-brand-100 dark:border-slate-700 dark:bg-slate-800 dark:text-brand-300 dark:hover:bg-slate-700"
        >
          {language === 'km' ? 'កញ្ចប់ និងតម្លៃ' : 'Plans & pricing'}
        </a>
      </nav>

      {CATEGORIES.map((category) => (
        <section key={category.label} className="space-y-4">
          <span className="inline-block rounded-full bg-brand-100 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-brand-700 dark:bg-slate-700 dark:text-brand-300">
            {category.label}
          </span>
          <div className="grid gap-4 sm:grid-cols-2">
            {category.lessons.map((lesson) => (
              <LessonCard key={lesson.id} lesson={lesson} />
            ))}
          </div>
        </section>
      ))}

      <section id="pricing" className="scroll-mt-24 space-y-4">
        <span className="inline-block rounded-full bg-brand-100 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-brand-700 dark:bg-slate-700 dark:text-brand-300">
          {language === 'km' ? 'គណនី' : 'Account'}
        </span>
        <article className="rounded-2xl border border-brand-100 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <p className="mb-1 text-[11px] font-bold uppercase tracking-[0.14em] text-brand-500">មេរៀនទី ១៥</p>
          <h3 className="mb-2 text-lg font-bold text-brand-700 dark:text-brand-300">កញ្ចប់ និងតម្លៃ</h3>
          <p className="mb-4 text-sm text-slate-500 dark:text-slate-400">តម្លើងកញ្ចប់ដែលសមនឹងបរិមាណមាតិកាដែលអ្នកបង្កើតជារៀងរាល់ខែ។</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[480px] border-collapse text-sm">
              <thead>
                <tr className="text-left text-[11px] font-bold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                  <th className="border-b border-brand-100 py-2 pr-4 dark:border-slate-700">កញ្ចប់</th>
                  <th className="border-b border-brand-100 py-2 pr-4 dark:border-slate-700">តម្លៃ/ខែ</th>
                  <th className="border-b border-brand-100 py-2 pr-4 dark:border-slate-700">អត្ថបទ</th>
                  <th className="border-b border-brand-100 py-2 pr-4 dark:border-slate-700">រូប</th>
                  <th className="border-b border-brand-100 py-2 pr-4 dark:border-slate-700">Video credit</th>
                  <th className="border-b border-brand-100 py-2 dark:border-slate-700">បទចម្រៀង</th>
                </tr>
              </thead>
              <tbody>
                {PRICING_ROWS.map((row) => (
                  <tr key={row.plan}>
                    <td className="border-b border-brand-50 py-2 pr-4 font-bold text-brand-700 dark:border-slate-700/60 dark:text-brand-300">{row.plan}</td>
                    <td className="border-b border-brand-50 py-2 pr-4 tabular-nums dark:border-slate-700/60">{row.price}</td>
                    <td className="border-b border-brand-50 py-2 pr-4 tabular-nums dark:border-slate-700/60">{row.text}</td>
                    <td className="border-b border-brand-50 py-2 pr-4 tabular-nums dark:border-slate-700/60">{row.image}</td>
                    <td className="border-b border-brand-50 py-2 pr-4 tabular-nums dark:border-slate-700/60">{row.video}</td>
                    <td className="border-b border-brand-50 py-2 tabular-nums dark:border-slate-700/60">{row.song}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
            វីដេអូខ្លី ១ ប្រើ ១ credit · វីដេអូនិយាយខ្មែរ ប្រើ ២ credit។ ការទូទាត់អនឡាញមិនទាន់បើកទេ — ទំនាក់ទំនងផ្ទាល់ដើម្បីតម្លើងកញ្ចប់។
          </p>
        </article>
      </section>

      <section className="space-y-4">
        <span className="inline-block rounded-full bg-brand-100 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-brand-700 dark:bg-slate-700 dark:text-brand-300">
          គន្លឹះសម្រាប់អ្នកប្រើថ្មី
        </span>
        <article className="rounded-2xl border border-brand-100 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <StepList
            steps={[
              <>បំពេញព័ត៌មានអាជីវកម្មមុនគេ — គ្រប់ឧបករណ៍ទាំងអស់សរសេរបានត្រឹមត្រូវជាងបើ AI ស្គាល់អាជីវកម្មអ្នក</>,
              <>ប្រាប់ AI ឲ្យច្បាស់អំពីអតិថិជន និងអារម្មណ៍ដែលចង់បាន</>,
              <>ពិនិត្យ និងកែលទ្ធផល AI រាល់ពេលមុនផុស — AI ជួយរៀបចំ ប៉ុន្តែអ្នកជាអ្នកពិនិត្យ និងអនុម័តជានិច្ច</>,
              <>TikTok និង Reels ប្រើវីដេអូបញ្ឈរ 9:16</>,
              <>បើកផ្ទាំងទុក រហូតដល់វីដេអូ ឬបទចម្រៀងរួចរាល់</>,
              <>ផុស TikTok/YouTube លើកដំបូង ជ្រើស Private/Unlisted ដើម្បីសាកល្បងមុនផុសសាធារណៈ</>,
            ]}
          />
          <p className="mt-4 rounded-xl bg-brand-50 px-4 py-2.5 text-xs leading-relaxed text-brand-700 dark:bg-slate-700/60 dark:text-brand-200">
            <b>មានចម្ងល់?</b> ចុច «មានចម្ងល់? សួរតាម Telegram» នៅខាងក្រោមម៉ឺនុយខាងឆ្វេង។
          </p>
        </article>
      </section>
    </div>
  );
};

export default HelpGuide;
