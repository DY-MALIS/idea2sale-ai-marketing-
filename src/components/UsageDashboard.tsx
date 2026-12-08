import { useEffect, useMemo, useState } from 'react';
import { AreaChart, Area, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Activity, ArrowDownToLine, CalendarDays, Image, Music2, RefreshCw, Search, Sparkles, Users, Video } from 'lucide-react';
import { auth } from '../lib/firebase';
import { useIsAdmin } from '../hooks/useIsAdmin';
import { useAuth } from '../contexts/AuthContext';
import { useLanguage } from '../contexts/LanguageContext';

type Category = 'text' | 'image' | 'video' | 'music';
type Counts = Partial<Record<Category, number>>;
type UsageUser = {
  uid: string;
  name: string;
  email: string;
  counts: Counts;
  chargedCounts: Counts;
  featureCounts: Record<string, number>;
};
type Dashboard = {
  month: string;
  rows: UsageUser[];
  totals: { userCount: number; activeUsers: number; counts: Counts; chargedCounts: Counts };
  trend: Array<{ day: string; text: number; image: number; video: number; music: number; activeUsers: number }>;
};

const categories = [
  { id: 'text' as const, en: 'AI text', km: 'AI អត្ថបទ', icon: Sparkles, color: '#8b5cf6', light: 'bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300' },
  { id: 'image' as const, en: 'Images', km: 'រូបភាព', icon: Image, color: '#f59e0b', light: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300' },
  { id: 'video' as const, en: 'Videos', km: 'វីដេអូ', icon: Video, color: '#ec4899', light: 'bg-pink-100 text-pink-700 dark:bg-pink-500/15 dark:text-pink-300' },
  { id: 'music' as const, en: 'Songs', km: 'បទចម្រៀង', icon: Music2, color: '#06b6d4', light: 'bg-cyan-100 text-cyan-700 dark:bg-cyan-500/15 dark:text-cyan-300' },
];

const bangkokMonth = () => new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 7);
const count = (counts: Counts, category: Category) => Number(counts?.[category] || 0);
const total = (counts: Counts) => categories.reduce((sum, category) => sum + count(counts, category.id), 0);
const csvCell = (value: string | number) => {
  const raw = String(value ?? '');
  const safe = /^[=+\-@\t]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
};

export default function UsageDashboard() {
  const { language } = useLanguage();
  const km = language === 'km';
  const { isAdmin, checking } = useIsAdmin();
  const { isDemoMode } = useAuth();
  const [month, setMonth] = useState(bangkokMonth);
  const [data, setData] = useState<Dashboard | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [search, setSearch] = useState('');
  const [activeOnly, setActiveOnly] = useState(false);
  const [page, setPage] = useState(0);

  useEffect(() => {
    if (checking || !isAdmin || isDemoMode) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    void (async () => {
      const user = auth.currentUser;
      if (!user) throw new Error('Admin sign-in required.');
      const token = await user.getIdToken();
      const response = await fetch(`/api/admin/usage?month=${encodeURIComponent(month)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Could not load usage.');
      if (!cancelled) setData(result);
    })().catch((caught) => {
      if (!cancelled) setError(caught instanceof Error ? caught.message : 'Could not load usage.');
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [checking, isAdmin, isDemoMode, month, refresh]);

  const filtered = useMemo(() => (data?.rows || []).filter((row) => {
    const matches = `${row.name} ${row.email} ${row.uid}`.toLowerCase().includes(search.trim().toLowerCase());
    return matches && (!activeOnly || total(row.counts) > 0);
  }).sort((a, b) => total(b.counts) - total(a.counts) || a.email.localeCompare(b.email)), [data, search, activeOnly]);
  const pageSize = 25;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const visibleRows = filtered.slice(page * pageSize, (page + 1) * pageSize);
  const monthLabel = new Date(`${month}-01T00:00:00.000Z`).toLocaleDateString(km ? 'km-KH' : 'en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const chartData = useMemo(() => {
    if (!data) return [];
    const byDay = new Map(data.trend.map((point) => [point.day, point]));
    const days = new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate();
    const lastDay = month === bangkokMonth() ? Number(new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(8, 10)) : days;
    return Array.from({ length: lastDay }, (_, index) => {
      const day = `${month}-${String(index + 1).padStart(2, '0')}`;
      return byDay.get(day) || { day, text: 0, image: 0, video: 0, music: 0, activeUsers: 0 };
    });
  }, [data, month]);

  const downloadCsv = () => {
    if (!data) return;
    const header = ['User ID', 'Name', 'Email', ...categories.map((c) => `${c.en} uses`),
      ...categories.map((c) => `${c.en} counted`), 'Features'];
    const rows = data.rows.map((row) => [row.uid, row.name, row.email,
      ...categories.map((c) => count(row.counts, c.id)),
      ...categories.map((c) => count(row.chargedCounts, c.id)),
      Object.entries(row.featureCounts).map(([feature, units]) => `${feature}: ${units}`).join('; ')]);
    const csv = `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `aime-usage-${month}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  if (checking) return <div className="min-h-64 animate-pulse rounded-3xl bg-white/70 dark:bg-slate-800/70" aria-label="Checking admin access" />;
  if (!isAdmin || isDemoMode) return <div className="rounded-3xl border border-amber-200 bg-amber-50 p-8 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">{km ? 'ផ្ទាំងនេះសម្រាប់អ្នកគ្រប់គ្រងប៉ុណ្ណោះ។' : 'This dashboard is for administrators only.'}</div>;

  return <div className="space-y-6 pb-10 text-slate-900 dark:text-slate-100">
    <header className="relative overflow-hidden rounded-[2rem] border border-white/10 bg-[#15152d] p-6 text-white shadow-[0_28px_80px_-40px_rgba(20,20,50,0.8)] sm:p-8 lg:p-10">
      <div className="pointer-events-none absolute -right-16 -top-32 h-96 w-96 rounded-full bg-orange-500/25 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-32 left-1/4 h-72 w-72 rounded-full bg-violet-500/20 blur-3xl" />
      <div className="relative flex flex-col gap-7 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-2xl">
          <span className="inline-flex items-center gap-2 rounded-full border border-orange-300/30 bg-orange-300/10 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.18em] text-orange-200"><Activity size={13} /> {km ? 'ផ្ទាំងគ្រប់គ្រង' : 'Admin intelligence'}</span>
          <h1 className="mt-5 font-display text-3xl font-bold tracking-tight sm:text-4xl lg:text-5xl">{km ? 'ការប្រើប្រាស់កម្មវិធី' : 'Usage dashboard'}</h1>
          <p className="mt-3 max-w-xl text-sm leading-6 text-white/70 sm:text-base">{km ? 'មើលការប្រើប្រាស់ credit របស់អ្នកប្រើទាំងអស់ តាមថ្ងៃ និងតាមខែ នៅកន្លែងតែមួយ។' : 'See every account’s tracked credit activity, daily movement, and monthly totals in one place.'}</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs font-semibold text-white/70"><span className="mb-2 flex items-center gap-2"><CalendarDays size={14} /> {km ? 'ជ្រើសខែ' : 'Select month'}</span><input aria-label={km ? 'ជ្រើសខែ' : 'Select month'} type="month" value={month} onChange={(event) => { setMonth(event.target.value); setPage(0); }} className="h-11 rounded-xl border border-white/20 bg-white/10 px-3 text-sm font-semibold text-white [color-scheme:dark] focus:outline-none focus:ring-2 focus:ring-orange-300" /></label>
          <button type="button" onClick={() => setRefresh((value) => value + 1)} aria-label={km ? 'ផ្ទុកឡើងវិញ' : 'Refresh data'} className="grid h-11 w-11 place-items-center rounded-xl border border-white/20 bg-white/10 transition hover:bg-white/20"><RefreshCw size={18} className={loading ? 'animate-spin' : ''} /></button>
          <button type="button" onClick={downloadCsv} disabled={!data} className="inline-flex h-11 items-center gap-2 rounded-xl bg-orange-400 px-4 text-sm font-bold text-[#22142a] shadow-lg shadow-orange-500/20 transition hover:bg-orange-300 disabled:opacity-50"><ArrowDownToLine size={16} /> {km ? 'ទាញយក CSV' : 'Export CSV'}</button>
        </div>
      </div>
    </header>

    {error && <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">{error}</div>}
    {loading && !data && <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{categories.map((c) => <div key={c.id} className="h-36 animate-pulse rounded-3xl bg-white/70 dark:bg-slate-800/70" />)}</div>}
    {data && <>
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div><p className="text-xs font-bold uppercase tracking-[0.18em] text-orange-600 dark:text-orange-300">{km ? 'របាយការណ៍ប្រចាំខែ' : 'Monthly overview'}</p><h2 className="mt-1 text-xl font-bold">{monthLabel}</h2></div>
        <p className="text-xs text-slate-500 dark:text-slate-400">{km ? 'ទិន្នន័យចាប់ផ្តើមពីថ្ងៃដែលប្រព័ន្ធកត់ត្រាត្រូវបានដាក់ឱ្យប្រើ' : 'Data begins when usage tracking was deployed'}</p>
      </div>
      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label={km ? 'សង្ខេបការប្រើប្រាស់' : 'Usage summary'}>
        {categories.map((category) => <article key={category.id} className="group rounded-3xl border border-slate-200/80 bg-white p-5 shadow-[0_16px_45px_-34px_rgba(30,30,60,0.6)] transition hover:-translate-y-0.5 hover:shadow-lg dark:border-slate-700 dark:bg-slate-800/90">
          <div className="flex items-start justify-between"><span className={`grid h-11 w-11 place-items-center rounded-2xl ${category.light}`}><category.icon size={21} /></span><span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{km ? 'ខែនេះ' : 'This month'}</span></div>
          <p className="mt-5 text-sm font-medium text-slate-500 dark:text-slate-400">{km ? category.km : category.en}</p>
          <p className="mt-1 text-3xl font-bold tabular-nums">{count(data.totals.counts, category.id).toLocaleString()}</p>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{count(data.totals.chargedCounts, category.id).toLocaleString()} {km ? 'រាប់ក្នុងកូតា' : 'counted toward limits'}</p>
        </article>)}
      </section>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(260px,0.8fr)]">
        <section className="min-w-0 rounded-3xl border border-slate-200/80 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-800/90 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-lg font-bold">{km ? 'សកម្មភាពតាមថ្ងៃ' : 'Daily activity'}</h2><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{km ? 'ចំនួនប្រើប្រាស់តាមប្រភេទក្នុងខែដែលបានជ្រើស' : 'Tracked uses by category across the selected month'}</p></div><span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600 dark:bg-slate-700 dark:text-slate-300">{chartData.length} {km ? 'ថ្ងៃ' : 'days'}</span></div>
          <div className="mt-5 h-64 min-w-0" role="img" aria-label={km ? 'ក្រាហ្វបង្ហាញការប្រើប្រាស់តាមថ្ងៃ' : 'Area chart of daily usage by category'}>
            <ResponsiveContainer width="100%" height="100%"><AreaChart data={chartData} margin={{ top: 5, right: 5, bottom: 0, left: -20 }}>
              <defs>{categories.map((category) => <linearGradient key={category.id} id={`usage-${category.id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={category.color} stopOpacity={0.35} /><stop offset="100%" stopColor={category.color} stopOpacity={0.02} /></linearGradient>)}</defs>
              <CartesianGrid strokeDasharray="4 6" stroke="#cbd5e1" opacity={0.45} vertical={false} />
              <XAxis dataKey="day" tickFormatter={(value: string) => value.slice(8)} tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
              <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
              <Tooltip contentStyle={{ borderRadius: 16, border: '1px solid #e2e8f0', boxShadow: '0 18px 40px -24px #334155' }} />
              {categories.map((category) => <Area key={category.id} type="monotone" dataKey={category.id} name={km ? category.km : category.en} stroke={category.color} strokeWidth={2} fill={`url(#usage-${category.id})`} dot={false} activeDot={{ r: 4 }} />)}
            </AreaChart></ResponsiveContainer>
          </div>
          <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2">{categories.map((category) => <span key={category.id} className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300"><span className="h-2.5 w-2.5 rounded-full" style={{ background: category.color }} />{km ? category.km : category.en}</span>)}</div>
        </section>
        <section className="rounded-3xl border border-slate-200/80 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-800/90 sm:p-6">
          <h2 className="text-lg font-bold">{km ? 'អ្នកប្រើសកម្ម' : 'Active accounts'}</h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{km ? 'គណនីដែលប្រើមុខងារដែលមានកូតាក្នុងខែនេះ' : 'Accounts with tracked activity this month'}</p>
          <div className="mt-7 flex items-end gap-3"><span className="text-5xl font-bold tabular-nums text-[#17162e] dark:text-white">{data.totals.activeUsers.toLocaleString()}</span><span className="pb-1 text-sm text-slate-500">/ {data.totals.userCount.toLocaleString()} {km ? 'គណនី' : 'accounts'}</span></div>
          <div className="mt-5 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700"><div className="h-full rounded-full bg-gradient-to-r from-orange-400 to-pink-500" style={{ width: `${data.totals.userCount ? Math.min(100, data.totals.activeUsers / data.totals.userCount * 100) : 0}%` }} /></div>
          <p className="mt-5 text-sm font-medium text-slate-600 dark:text-slate-300">{km ? 'សរុបការប្រើប្រាស់' : 'Total tracked uses'} <strong className="float-right text-slate-900 dark:text-white">{total(data.totals.counts).toLocaleString()}</strong></p>
          <p className="mt-3 text-sm font-medium text-slate-600 dark:text-slate-300">{km ? 'រាប់ក្នុងកូតា' : 'Counted toward limits'} <strong className="float-right text-slate-900 dark:text-white">{total(data.totals.chargedCounts).toLocaleString()}</strong></p>
          <div className="mt-6 rounded-2xl border border-orange-200/60 bg-orange-50/70 p-4 text-xs leading-5 text-orange-900 dark:border-orange-500/20 dark:bg-orange-500/10 dark:text-orange-200">{km ? 'ចំនួននេះរាប់ពេលចាប់ផ្តើមសំណើ AI។ សំណើដែលបរាជ័យអាចនៅតែមានក្នុងរបាយការណ៍។' : 'Usage is recorded when an AI request starts. Failed provider requests may still appear.'}</div>
        </section>
      </div>

      <section className="overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800/90">
        <div className="flex flex-col gap-4 border-b border-slate-100 p-5 dark:border-slate-700 sm:flex-row sm:items-end sm:justify-between sm:p-6"><div><p className="text-xs font-bold uppercase tracking-[0.16em] text-orange-600 dark:text-orange-300">{km ? 'គណនីទាំងអស់' : 'All accounts'}</p><h2 className="mt-1 text-xl font-bold">{km ? 'ការប្រើប្រាស់តាមអ្នកប្រើ' : 'Usage by user'}</h2><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{filtered.length} {km ? 'គណនីបង្ហាញ' : 'accounts shown'}</p></div><div className="flex flex-wrap items-center gap-2"><label className="relative min-w-[210px] flex-1"><Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} placeholder={km ? 'ស្វែងរកឈ្មោះ ឬអ៊ីមែល' : 'Search name or email'} aria-label={km ? 'ស្វែងរកអ្នកប្រើ' : 'Search users'} className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm outline-none focus:border-orange-400 focus:ring-2 focus:ring-orange-400/20 dark:border-slate-600 dark:bg-slate-900" /></label><button type="button" onClick={() => { setActiveOnly(!activeOnly); setPage(0); }} aria-pressed={activeOnly} className={`h-10 whitespace-nowrap rounded-xl border px-3 text-xs font-bold transition ${activeOnly ? 'border-orange-300 bg-orange-100 text-orange-800 dark:border-orange-500/40 dark:bg-orange-500/20 dark:text-orange-200' : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700'}`}>{km ? 'សកម្មប៉ុណ្ណោះ' : 'Active only'}</button></div></div>
        <div className="overflow-x-auto"><table className="w-full min-w-[780px] text-left text-sm"><thead className="bg-slate-50/80 text-xs font-bold uppercase tracking-wider text-slate-500 dark:bg-slate-900/50 dark:text-slate-400"><tr><th className="px-5 py-3">{km ? 'អ្នកប្រើ' : 'User'}</th>{categories.map((category) => <th key={category.id} className="px-3 py-3 text-right">{km ? category.km : category.en}</th>)}<th className="px-5 py-3 text-right">{km ? 'សរុប' : 'Total'}</th></tr></thead><tbody className="divide-y divide-slate-100 dark:divide-slate-700">{visibleRows.map((row) => <tr key={row.uid} className="transition hover:bg-orange-50/40 dark:hover:bg-slate-700/40"><td className="px-5 py-4"><div className="flex items-center gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-orange-100 to-pink-100 text-sm font-bold text-orange-800 dark:from-orange-500/20 dark:to-pink-500/20 dark:text-orange-200">{(row.name || row.email || '?').charAt(0).toUpperCase()}</span><div className="min-w-0"><p className="max-w-[200px] truncate font-semibold">{row.name || row.email || row.uid}</p><p className="max-w-[200px] truncate text-xs text-slate-500 dark:text-slate-400">{row.email || row.uid}</p></div></div></td>{categories.map((category) => <td key={category.id} className="px-3 py-4 text-right font-medium tabular-nums">{count(row.counts, category.id)}</td>)}<td className="px-5 py-4 text-right font-bold tabular-nums">{total(row.counts)}</td></tr>)}</tbody></table>{!visibleRows.length && <div className="p-10 text-center text-sm text-slate-500"><Users className="mx-auto mb-3 text-slate-300" size={28} />{km ? 'មិនមានអ្នកប្រើត្រូវនឹងការស្វែងរកនេះទេ។' : 'No accounts match this view.'}</div>}</div>
        <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-5 py-4 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400"><span>{km ? 'ទំព័រ' : 'Page'} {page + 1} / {totalPages}</span><div className="flex gap-2"><button type="button" disabled={page === 0} onClick={() => setPage(page - 1)} className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold text-slate-700 disabled:opacity-40 dark:border-slate-600 dark:text-slate-200">{km ? 'មុន' : 'Previous'}</button><button type="button" disabled={page + 1 >= totalPages} onClick={() => setPage(page + 1)} className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold text-slate-700 disabled:opacity-40 dark:border-slate-600 dark:text-slate-200">{km ? 'បន្ទាប់' : 'Next'}</button></div></div>
      </section>
    </>}
  </div>;
}
