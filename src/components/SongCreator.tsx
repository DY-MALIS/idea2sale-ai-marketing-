import { useEffect, useState } from 'react';
import { Download, Loader2, Music2, Sparkles } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useLanguage } from '../contexts/LanguageContext';

type MusicStatus = 'IN_QUEUE' | 'IN_PROGRESS' | 'COMPLETED';

const musicPresets = [
  { name: 'Khmer Pop', direction: 'Modern Khmer pop with a memorable melody, warm synths, gentle traditional Khmer-inspired instruments, and a steady mid-tempo beat.' },
  { name: 'Acoustic', direction: 'Warm acoustic guitar and soft piano, intimate vocals, a gentle rhythm, and an organic arrangement.' },
  { name: 'Dance', direction: 'Upbeat dance pop with a strong four-on-the-floor beat, bright synth hooks, and energetic bass.' },
  { name: 'Hip hop', direction: 'Contemporary hip hop with punchy drums, deep bass, rhythmic verses, and a catchy sung chorus.' },
  { name: 'Sad', direction: 'A sad, melancholic song in a minor key with a slow tempo, soft piano, gentle strings, restrained drums, an intimate vocal delivery, and a heartfelt melody.' },
  { name: 'Ballad', direction: 'Emotional piano ballad with subtle strings, a slow tempo, expressive vocals, and a soaring chorus.' },
  { name: 'Traditional Khmer inspired', direction: 'A contemporary song inspired by traditional Khmer instruments and melodic phrasing, blended with a polished modern arrangement.' },
] as const;

const musicRequest = async (action: 'start' | 'status', token: string, body: Record<string, unknown>) => {
  const response = await fetch('/api/music', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, ...body }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Song generation failed.');
  return data as { requestId?: string; status?: MusicStatus; audioUrl?: string };
};

export default function SongCreator() {
  const { user } = useAuth();
  const { language } = useLanguage();
  const km = language === 'km';
  const [idea, setIdea] = useState('');
  const [musicMode, setMusicMode] = useState<'preset' | 'prompt'>('preset');
  const [preset, setPreset] = useState<(typeof musicPresets)[number]['name']>('Khmer Pop');
  const [musicPrompt, setMusicPrompt] = useState('');
  const [vocalLanguage, setVocalLanguage] = useState<'Khmer' | 'English'>('Khmer');
  const [voice, setVoice] = useState<'female' | 'male'>('female');
  const [instrumental, setInstrumental] = useState(false);
  const [lyrics, setLyrics] = useState('');
  const [starting, setStarting] = useState(false);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [status, setStatus] = useState<MusicStatus | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [pollingPaused, setPollingPaused] = useState(false);
  const [pollRevision, setPollRevision] = useState(0);

  const storageKey = user?.uid ? `aime_song_job_${user.uid}` : '';

  useEffect(() => {
    if (!storageKey) return;
    const saved = sessionStorage.getItem(storageKey);
    setRequestId(saved || null);
    setAudioUrl(sessionStorage.getItem(`${storageKey}_audio`));
  }, [storageKey]);

  useEffect(() => {
    if (!requestId || !user || !storageKey) return;
    let active = true;
    let inFlight = false;
    let pollCount = 0;
    const check = async () => {
      if (inFlight || !active) return;
      inFlight = true;
      try {
        const token = await user.getIdToken();
        const result = await musicRequest('status', token, { requestId });
        if (!active) return;
        setStatus(result.status || 'IN_PROGRESS');
        setError('');
        if (result.status === 'COMPLETED' && result.audioUrl) {
          setAudioUrl(result.audioUrl);
          setRequestId(null);
          sessionStorage.removeItem(storageKey);
          sessionStorage.setItem(`${storageKey}_audio`, result.audioUrl);
        }
      } catch (caught) {
        if (!active) return;
        const message = caught instanceof Error ? caught.message : 'Could not check the song.';
        setError(message);
        if (/Song generation failed|completed without an audio file|Song request not found/i.test(message)) {
          setRequestId(null);
          sessionStorage.removeItem(storageKey);
        }
      } finally {
        inFlight = false;
      }
    };
    void check();
    const timer = window.setInterval(() => {
      if (++pollCount <= 120) void check();
      else { window.clearInterval(timer); setPollingPaused(true); }
    }, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [requestId, user, storageKey, pollRevision]);

  const generate = async () => {
    if (!user || starting || requestId) return;
    if (!idea.trim() && (instrumental || !lyrics.trim())) {
      setError(km ? 'សូមសរសេរប្រធានបទបទចម្រៀងជាមុន។' : 'Describe the song first.');
      return;
    }
    if (musicMode === 'prompt' && !musicPrompt.trim()) {
      setError(km ? 'សូមសរសេរ prompt សម្រាប់ភ្លេង។' : 'Describe the music you want.');
      return;
    }
    setStarting(true);
    setError('');
    setAudioUrl(null);
    sessionStorage.removeItem(`${storageKey}_audio`);
    setStatus(null);
    setPollingPaused(false);
    try {
      const token = await user.getIdToken();
      const musicDirection = musicMode === 'preset'
        ? musicPresets.find((item) => item.name === preset)?.direction
        : musicPrompt.trim();
      const prompt = `${musicDirection} ${idea.trim() ? `Song topic: ${idea.trim()}.` : ''} ${instrumental
        ? 'Instrumental only, no singing.'
        : `Sing in ${vocalLanguage} with a natural ${voice} voice. Keep the lyrics in ${vocalLanguage}.`} Clear melody and professional arrangement.`;
      const result = await musicRequest('start', token, { prompt, lyrics: instrumental ? '' : lyrics.trim(), instrumental });
      if (!result.requestId) throw new Error('Music service did not return a job.');
      sessionStorage.setItem(storageKey, result.requestId);
      setRequestId(result.requestId);
      setStatus('IN_QUEUE');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Song generation failed.');
    } finally {
      setStarting(false);
    }
  };

  const fieldClass = 'w-full rounded-2xl border border-brand-200 bg-brand-50 p-4 text-sm text-slate-900 outline-none focus:ring-2 focus:ring-brand-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100';
  const labelClass = 'block text-xs font-bold uppercase tracking-wider text-brand-500 dark:text-brand-400';

  return <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
    <div className="glass space-y-5 rounded-[2.5rem] p-6 lg:col-span-5 lg:p-8">
      <div>
        <h3 className="flex items-center gap-2 text-xl font-bold text-brand-700 dark:text-brand-300"><Music2 size={22} />{km ? 'បង្កើតបទចម្រៀង AI' : 'AI Song Creator'}</h3>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{km ? 'បង្កើតបទមានសំឡេងច្រៀង ឬតន្ត្រីសុទ្ធ។' : 'Make a song with vocals or instrumental music.'}</p>
      </div>

      <label className="space-y-2">
        <span className={labelClass}>{km ? 'ប្រធានបទ និងអារម្មណ៍' : 'Song idea and mood'}</span>
        <textarea value={idea} onChange={(event) => setIdea(event.target.value)} maxLength={1500} rows={4}
          placeholder={km ? 'ឧ. បទចម្រៀងអំពីការចាប់ផ្តើមអាជីវកម្មថ្មី បែបសប្បាយ និងមានក្តីសង្ឃឹម' : 'e.g. An uplifting song about starting a new business'} className={fieldClass} />
      </label>
      <fieldset className="space-y-3">
        <legend className={labelClass}>{km ? 'ជ្រើសរើសរបៀបបង្កើតភ្លេង' : 'Choose how to create the music'}</legend>
        <div className="flex flex-wrap gap-2">
          {(['preset', 'prompt'] as const).map((mode) => <button key={mode} type="button" onClick={() => setMusicMode(mode)} aria-pressed={musicMode === mode}
            className={`rounded-full border px-4 py-2 text-sm font-semibold ${musicMode === mode ? 'border-brand-500 bg-brand-500 text-white' : 'border-brand-200 text-slate-600 dark:text-slate-200'}`}>
            {mode === 'preset' ? (km ? 'ជ្រើសស្ទីលភ្លេង' : 'Choose a music style') : (km ? 'សរសេរ prompt ភ្លេង' : 'Write a music prompt')}
          </button>)}
        </div>
        {musicMode === 'preset' ? <div className="flex flex-wrap gap-2" aria-label={km ? 'ស្ទីលភ្លេង' : 'Music styles'}>
          {musicPresets.map((item) => <button key={item.name} type="button" onClick={() => setPreset(item.name)} aria-pressed={preset === item.name}
            className={`rounded-xl border px-3 py-2 text-sm font-medium ${preset === item.name ? 'border-orange-500 bg-orange-500/15 text-brand-700 dark:text-brand-200' : 'border-brand-200 text-slate-600 dark:text-slate-200'}`}>
            {km && item.name === 'Sad' ? 'កម្សត់ (Sad)' : item.name}
          </button>)}
          <p className="w-full text-xs text-slate-500 dark:text-slate-400">{km ? 'ជ្រើសស្ទីលមួយ ដើម្បីឲ្យ AI បង្កើតភ្លេងថ្មីតាមស្ទីលនោះ។' : 'Pick a style and AI will generate new music in that style.'}</p>
        </div> : <label className="block space-y-2">
          <span className={labelClass}>{km ? 'ពិពណ៌នាភ្លេងដែលអ្នកចង់បាន' : 'Describe your music'}</span>
          <textarea value={musicPrompt} onChange={(event) => setMusicPrompt(event.target.value)} maxLength={1500} rows={4}
            placeholder={km ? 'ឧ. ភ្លេងសប្បាយៗ ចង្វាក់លឿន មានហ្គីតា ព្យាណូ និងស្គរ សម្រាប់បទចម្រៀងផ្សព្វផ្សាយ...' : 'e.g. Upbeat music with guitar, piano and drums; 110 BPM, joyful mood, catchy chorus...'} className={fieldClass} />
        </label>}
      </fieldset>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label className="space-y-2"><span className={labelClass}>{km ? 'ភាសាច្រៀង' : 'Singing language'}</span>
          <select value={vocalLanguage} onChange={(event) => setVocalLanguage(event.target.value as 'Khmer' | 'English')} disabled={instrumental} className={fieldClass}>
            <option value="Khmer">ខ្មែរ</option><option value="English">English</option>
          </select>
        </label>
      </div>
      <label className="flex items-center gap-3 text-sm font-semibold text-slate-700 dark:text-slate-200">
        <input type="checkbox" checked={instrumental} onChange={(event) => setInstrumental(event.target.checked)} className="h-4 w-4 accent-orange-500" />
        {km ? 'តន្ត្រីសុទ្ធ (គ្មានសំឡេងច្រៀង)' : 'Instrumental (no vocals)'}
      </label>
      {!instrumental && <>
        <fieldset className="space-y-2"><legend className={labelClass}>{km ? 'សំឡេងអ្នកច្រៀង' : 'Singing voice'}</legend>
          <div className="flex gap-2">{(['female', 'male'] as const).map((item) => <button key={item} type="button" onClick={() => setVoice(item)} aria-pressed={voice === item}
            className={`rounded-full border px-4 py-2 text-sm font-semibold ${voice === item ? 'border-brand-500 bg-brand-500 text-white' : 'border-brand-200 text-slate-600 dark:text-slate-200'}`}>
            {item === 'female' ? (km ? 'ស្រី' : 'Female') : (km ? 'ប្រុស' : 'Male')}
          </button>)}</div>
        </fieldset>
        <label className="space-y-2"><span className={labelClass}>{km ? 'ទំនុកច្រៀង (អាចទុកទទេឱ្យ AI សរសេរ)' : 'Lyrics (optional; AI can write them)'}</span>
          <textarea value={lyrics} onChange={(event) => setLyrics(event.target.value)} maxLength={3500} rows={6}
            placeholder={km ? '[Verse]\nថ្ងៃថ្មីចាប់ផ្តើម...\n[Chorus]\nយើងទៅមុខជាមួយគ្នា...' : '[Verse]\nA new day begins...\n[Chorus]\nWe move forward together...'} className={fieldClass} />
        </label>
        {vocalLanguage === 'Khmer' && <p className="text-xs text-amber-600 dark:text-amber-300">{km ? 'សំឡេងច្រៀងខ្មែរកំពុងសាកល្បង។ សូមស្តាប់មុនយកទៅផ្សព្វផ្សាយ។' : 'Khmer singing is experimental. Preview before publishing.'}</p>}
      </>}
      <button type="button" onClick={() => void generate()} disabled={!user || starting || !!requestId}
        className="flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-brand-600 to-crab-shell px-5 font-bold text-white shadow-lg disabled:cursor-not-allowed disabled:opacity-60">
        {starting || requestId ? <Loader2 size={19} className="animate-spin" /> : <Sparkles size={19} />}
        {starting || requestId ? (km ? 'កំពុងបង្កើតបទចម្រៀង...' : 'Creating song...') : (km ? 'បង្កើតបទចម្រៀង' : 'Generate song')}
      </button>
      {!user && <p className="text-sm text-amber-600">{km ? 'សូមចូលគណនីជាមុន។' : 'Sign in first.'}</p>}
      {error && <p role="alert" className="rounded-xl bg-red-500/10 p-3 text-sm font-semibold text-red-600 dark:text-red-300">{error}</p>}
    </div>

    <div className="glass flex min-h-[420px] flex-col rounded-[2.5rem] p-6 lg:col-span-7 lg:p-8">
      <h3 className="flex items-center gap-2 text-xl font-bold text-brand-700 dark:text-brand-300"><Music2 size={22} />{km ? 'លទ្ធផលបទចម្រៀង' : 'Song result'}</h3>
      <div className="flex flex-1 flex-col items-center justify-center gap-5 text-center">
        {audioUrl ? <>
          <Music2 size={52} className="text-brand-500" />
          <audio src={audioUrl} controls className="w-full max-w-xl" />
          <a href={audioUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-xl border border-brand-300 px-4 py-2 font-semibold text-brand-700 dark:text-brand-300">
            <Download size={17} />{km ? 'បើក MP3 ដើម្បីទាញយក' : 'Open MP3 to download'}
          </a>
        </> : requestId ? <>
          <Loader2 size={44} className="animate-spin text-brand-500" />
          <p className="text-brand-700 dark:text-brand-300">{status === 'IN_QUEUE' ? (km ? 'កំពុងរង់ចាំ...' : 'Waiting in queue...') : (km ? 'កំពុងបង្កើតតន្ត្រី និងសំឡេងច្រៀង...' : 'Generating music and vocals...')}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">{km ? 'អាចទុកផ្ទាំងនេះ ហើយត្រឡប់មកមើលលទ្ធផលវិញ។' : 'You can leave this tab and return to check the result.'}</p>
          {pollingPaused && <button type="button" onClick={() => { setPollingPaused(false); setPollRevision((value) => value + 1); }} className="rounded-xl border border-brand-300 px-4 py-2 text-sm font-semibold text-brand-700 dark:text-brand-300">
            {km ? 'ពិនិត្យលទ្ធផលម្ដងទៀត' : 'Check again'}
          </button>}
        </> : <><Sparkles size={48} className="text-brand-300" /><p className="text-slate-500 dark:text-slate-400">{km ? 'បទចម្រៀងរបស់អ្នកនឹងបង្ហាញនៅទីនេះ។' : 'Your song will appear here.'}</p></>}
      </div>
    </div>
  </div>;
}
