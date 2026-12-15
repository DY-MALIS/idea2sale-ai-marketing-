import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ShieldCheck, LockKeyhole, FileWarning, DatabaseBackup, Activity, Users, Bot, AlertTriangle, ListChecks, ShieldAlert, Loader2, Download, UploadCloud, Mail, Copy, X } from 'lucide-react';
import { collection, query, orderBy, limit, onSnapshot, DocumentData } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { useIsAdmin } from '../hooks/useIsAdmin';

type ControlStatus = 'live' | 'partial' | 'missing';

interface Control {
  label: string;
  status: ControlStatus;
  detail: string;
}

const statusMeta: Record<ControlStatus, { text: string; className: string }> = {
  live: { text: 'Live', className: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' },
  partial: { text: 'Partial', className: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  missing: { text: 'Not implemented', className: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300' },
};

const controls: Control[] = [
  {
    label: 'Default-deny Firestore rules',
    status: 'live',
    detail: 'firestore.rules denies every path by default; each collection below is explicitly opened.',
  },
  {
    label: 'Per-user data isolation',
    status: 'live',
    detail: 'scheduled_posts, campaigns, reply_rules, audience_activity, and business_profiles only allow read/write where userId == the signed-in uid.',
  },
  {
    label: 'Owner-scoped Telegram CRM and inbox',
    status: 'live',
    detail: 'Owners with an activated bot can read their own Telegram leads and messages by ownerId. Administrators can inspect all records, including legacy shared-bot records. Writes are server-only.',
  },
  {
    label: 'Public TikTok analytics read',
    status: 'live',
    detail: 'tiktok_posts is private: admins can read all records, while signed-in users can read only records whose userId matches their own account. Anonymous and cross-account reads are denied.',
  },
  {
    label: 'Admin-gated deletes',
    status: 'live',
    detail: 'Sensitive cross-account data and destructive TikTok record deletion require an admins/{uid} document. Administrators can inspect all user data; standard accounts remain owner-scoped.',
  },
  {
    label: 'Server secrets never sent to client',
    status: 'live',
    detail: 'TikTok, ImageKit, OpenRouter, and Firebase Admin credentials stay in serverless functions. /api/config/check only returns booleans (key present or not), never the values.',
  },
  {
    label: 'Scheduled/cron endpoint authentication',
    status: 'live',
    detail: 'api/telegram/run-scheduled.js now refuses to run at all if CRON_SECRET is not configured (fails closed). Vercel Cron sends it automatically once the env var is set; .github/workflows/telegram-scheduler.yml sends it from a GitHub repo secret of the same name.',
  },
  {
    label: 'Audit logging',
    status: 'partial',
    detail: 'audit_logs records Telegram replies, publishing and cron actions, scheduled-post changes, Smart Reply rule changes, automation status, audience training, business-profile updates, and backup/restore. High-frequency AI chat autosaves are intentionally excluded.',
  },
  {
    label: 'Backup and restore',
    status: 'live',
    detail: 'Admins can download a versioned JSON backup and restore it safely with explicit confirmation. Production-scale point-in-time recovery should still be enabled in Firebase.',
  },
];

const monitoring = [
  'Telegram scheduled post failures',
  'TikTok publish errors (missing video.upload/video.publish scope)',
  'AI API failures (OpenRouter / Gemini)',
  'ImageKit upload failures',
  'Firestore rule denials',
  'Unusual Firebase Auth sign-in activity',
];

const SecurityCenter: React.FC = () => {
  const liveCount = controls.filter((c) => c.status === 'live').length;

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-sm font-bold uppercase tracking-[0.18em] text-brand-600">Admin Security</p>
          <h2 className="mt-2 text-4xl font-display font-bold text-slate-950 dark:text-slate-100">Security Overview</h2>
          <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-600 dark:text-slate-300">
            Each signed-in user has an owner-scoped business profile and operational records in one Firebase project.
            Administrators retain cross-account access. Give each company its own login and configure its Telegram bot
            and TikTok connection in that account before publishing.
          </p>
        </div>
        <div className="flex flex-col items-start gap-3 lg:items-end">
          <div className="rounded-lg border border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-900/30 px-4 py-3 text-sm font-semibold text-amber-900 dark:text-amber-300">
            {liveCount}/{controls.length} controls fully live — review "Partial" and "Not implemented" rows before handling sensitive data
          </div>
          <UsedEmailsButton />
        </div>
      </header>

      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {[
          { icon: ShieldCheck, label: 'Firestore rules', value: 'Default-deny + owner checks' },
          { icon: LockKeyhole, label: 'Secrets', value: 'Server-side only' },
          { icon: Bot, label: 'AI keys', value: 'Not exposed to client' },
          { icon: Activity, label: 'Audit logs', value: 'Key actions covered' },
        ].map((item) => (
          <div key={item.label} className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-800">
            <item.icon className="h-5 w-5 text-brand-700 dark:text-brand-400" />
            <p className="mt-4 text-xs font-bold uppercase tracking-[0.18em] text-slate-400 dark:text-slate-400">{item.label}</p>
            <p className="mt-1 text-lg font-bold text-slate-950 dark:text-slate-100">{item.value}</p>
          </div>
        ))}
      </section>

      <section className="rounded-lg border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <div className="border-b border-slate-100 px-6 py-4 flex items-center gap-2 dark:border-slate-700">
          <ListChecks className="h-5 w-5 text-brand-700 dark:text-brand-400" />
          <h3 className="text-lg font-bold text-slate-950 dark:text-slate-100">Access Control Checklist</h3>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-700">
          {controls.map((item) => (
            <div key={item.label} className="grid gap-3 px-6 py-4 md:grid-cols-[1fr_160px] md:items-center">
              <div>
                <p className="font-semibold text-slate-900 dark:text-slate-100">{item.label}</p>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{item.detail}</p>
              </div>
              <span className={`w-fit rounded-md px-3 py-1 text-xs font-bold uppercase tracking-wide ${statusMeta[item.status].className}`}>
                {statusMeta[item.status].text}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="grid gap-6 xl:grid-cols-3">
        <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <FileWarning className="h-5 w-5 text-brand-700 dark:text-brand-400" />
          <h3 className="mt-4 text-lg font-bold text-slate-950 dark:text-slate-100">Data Model</h3>
          <div className="mt-4 space-y-3 text-sm leading-6 text-slate-600 dark:text-slate-300">
            <p>Most collections are owned by a single userId and are only readable/writable by that user.</p>
            <p>Telegram CRM leads and messages carry an ownerId for each activated bot. Owners see their own records; admins can inspect all accounts and legacy shared-bot records.</p>
            <p>One Firebase login maps to one business profile. Separate staff accounts for the same company are not grouped into a shared company workspace.</p>
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <DatabaseBackup className="h-5 w-5 text-brand-700 dark:text-brand-400" />
          <h3 className="mt-4 text-lg font-bold text-slate-950 dark:text-slate-100">Backup and Recovery</h3>
          <div className="mt-4 space-y-3 text-sm leading-6 text-slate-600 dark:text-slate-300">
            <p>No backup schedule has been verified for this Firebase project. This is a Firebase console setting — nothing in this codebase can enable or verify it for you.</p>
            <p>To fix: Firebase console → Firestore Database → Backups → schedule daily/weekly exports to Cloud Storage, then actually restore one export into a scratch project to confirm it works before trusting it.</p>
            <p>Deleted records are not soft-deleted anywhere in the app — deletes are permanent.</p>
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <Users className="h-5 w-5 text-brand-700 dark:text-brand-400" />
          <h3 className="mt-4 text-lg font-bold text-slate-950 dark:text-slate-100">Admin Access</h3>
          <div className="mt-4 space-y-3 text-sm leading-6 text-slate-600 dark:text-slate-300">
            <p>Admin status is checked via an admins/{'{uid}'} Firestore document. There is still no in-app UI to create one (by design — it's a sensitive, rare action).</p>
            <p>To grant admin (needed for the Telegram CRM/inbox and deleting tiktok_posts records), run <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs dark:bg-slate-700">npm run grant-admin -- someone@example.com</code> from the server environment.</p>
          </div>
        </div>
      </section>

      <AdminBackupPanel />
      <AdminUserDataPanel />
      <AdminDataExplorerPanel />
      <AuditLogPanel />

      <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <div className="flex items-center gap-3">
          <AlertTriangle className="h-5 w-5 text-amber-600" />
          <h3 className="text-lg font-bold text-slate-950 dark:text-slate-100">Worth Monitoring</h3>
        </div>
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
          Scheduled publishing and AI delivery failures send best-effort Telegram admin alerts when
          TELEGRAM_ADMIN_CHAT_ID is configured. Firebase rule denials and unusual sign-ins still need monitoring in the Firebase console.
        </p>
        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {monitoring.map((item) => (
            <div key={item} className="rounded-md border border-slate-100 bg-slate-50 px-4 py-3 text-sm font-medium text-slate-700 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-300">
              {item}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};

const AdminBackupPanel: React.FC = () => {
  const { isAdmin, checking } = useIsAdmin();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'download' | 'restore' | null>(null);
  const [message, setMessage] = useState('');

  const getAdminToken = async () => {
    if (!auth.currentUser) throw new Error('Admin sign-in required.');
    return auth.currentUser.getIdToken();
  };

  const downloadBackup = async () => {
    setBusy('download');
    setMessage('');
    try {
      const token = await getAdminToken();
      const response = await fetch('/api/config/check?action=admin-backup', { headers: { Authorization: `Bearer ${token}` } });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Backup failed.');
      const blobUrl = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = `aime-backup-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      URL.revokeObjectURL(blobUrl);
      setMessage(`Backup downloaded: ${data.documentCount || 0} documents.`);
    } catch (error: any) {
      setMessage(error?.message || 'Backup failed.');
    } finally {
      setBusy(null);
    }
  };

  const restoreBackup = async (file: File) => {
    setBusy('restore');
    setMessage('');
    try {
      const backup = JSON.parse(await file.text());
      const confirmation = window.prompt('Type RESTORE to merge this backup into live Firestore. Existing matching documents may be overwritten.');
      if (confirmation !== 'RESTORE') {
        setMessage('Restore cancelled.');
        return;
      }
      const token = await getAdminToken();
      const response = await fetch('/api/config/check?action=admin-restore', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ backup, confirmation }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Restore failed.');
      setMessage(`Restore completed: ${data.restored || 0} documents merged.`);
    } catch (error: any) {
      setMessage(error?.message || 'Restore failed.');
    } finally {
      setBusy(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  if (checking || !isAdmin) return null;

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <div className="flex flex-col justify-between gap-5 md:flex-row md:items-center">
        <div>
          <div className="flex items-center gap-2">
            <DatabaseBackup className="h-5 w-5 text-brand-700 dark:text-brand-400" />
            <h3 className="text-lg font-bold text-slate-950 dark:text-slate-100">Admin Backup & Restore</h3>
          </div>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500 dark:text-slate-400">Download application data as versioned JSON. Restore merges documents and requires typing RESTORE; administrator roles and server secrets are never included.</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={downloadBackup} disabled={busy !== null} className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">
            {busy === 'download' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Download backup
          </button>
          <button type="button" onClick={() => fileInputRef.current?.click()} disabled={busy !== null} className="inline-flex items-center gap-2 rounded-lg border border-brand-300 px-4 py-2.5 text-sm font-bold text-brand-700 disabled:opacity-50 dark:border-slate-600 dark:text-brand-400">
            {busy === 'restore' ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />} Restore backup
          </button>
          <input ref={fileInputRef} type="file" accept="application/json,.json" className="hidden" aria-label="Choose backup JSON file" onChange={(event) => { const file = event.target.files?.[0]; if (file) void restoreBackup(file); }} />
        </div>
      </div>
      {message ? <p className="mt-4 rounded-lg bg-slate-50 px-4 py-3 text-sm font-medium text-slate-700 dark:bg-slate-700 dark:text-slate-200">{message}</p> : null}
    </section>
  );
};

interface AdminUserSubscription {
  planId: string | null;
  status: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
}

interface AdminUserSummary {
  uid: string;
  email?: string | null;
  displayName?: string | null;
  businessName?: string | null;
  disabled: boolean;
  isAdmin: boolean;
  createdAt?: string | null;
  lastSignInAt?: string | null;
  agentMessageCount: number;
  dataCounts: Record<string, number>;
  subscription: AdminUserSubscription | null;
}

const PAID_PLAN_LABELS: Record<string, string> = { starter: 'Starter', pro: 'Pro', business: 'Business' };
const PLAN_DURATIONS = [
  { label: '1 month', months: 1 },
  { label: '3 months', months: 3 },
  { label: '1 year', months: 12 },
];

// A subscription document can exist but have already lapsed (end date in the
// past) -- that account is back on Free even though a record is still there,
// same check activePlan()/api/_billing.js uses server-side for enforcement.
const activePaidPlanLabel = (subscription: AdminUserSubscription | null): string | null => {
  if (!subscription?.planId || subscription.status !== 'active' || !subscription.currentPeriodEnd) return null;
  const end = new Date(subscription.currentPeriodEnd);
  if (Number.isNaN(end.getTime()) || end.getTime() <= Date.now()) return null;
  const label = PAID_PLAN_LABELS[subscription.planId];
  return label ? `${label} · until ${end.toLocaleDateString()}` : null;
};

const AdminUserDataPanel: React.FC = () => {
  const { isAdmin, checking } = useIsAdmin();
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [planTarget, setPlanTarget] = useState<AdminUserSummary | null>(null);
  const accountGroups = [
    { title: 'Admins', accounts: users.filter((item) => item.isAdmin) },
    { title: 'Users', accounts: users.filter((item) => !item.isAdmin) },
  ];

  const loadUsers = async (signal?: AbortSignal) => {
    if (!auth.currentUser) return;
    try {
      const idToken = await auth.currentUser.getIdToken();
      const response = await fetch('/api/config/check?action=admin-users', {
        headers: { Authorization: `Bearer ${idToken}` },
        signal,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not load users.');
      setUsers(Array.isArray(data.users) ? data.users : []);
    } catch (loadError: any) {
      if (loadError?.name !== 'AbortError') setError(loadError?.message || 'Could not load users.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (checking) return;
    if (!isAdmin || !auth.currentUser) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    void loadUsers(controller.signal);
    return () => controller.abort();
  }, [checking, isAdmin]);

  return (
    <section className="rounded-lg border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <div className="flex items-center gap-2 border-b border-slate-100 px-6 py-4 dark:border-slate-700">
        <Users className="h-5 w-5 text-brand-700 dark:text-brand-400" />
        <h3 className="text-lg font-bold text-slate-950 dark:text-slate-100">Admin User Data</h3>
      </div>
      {checking || loading ? (
        <div className="flex justify-center p-10"><Loader2 className="h-5 w-5 animate-spin text-brand-400" /></div>
      ) : !isAdmin ? (
        <p className="px-6 py-8 text-sm text-slate-500">Admin access required.</p>
      ) : error ? (
        <p className="px-6 py-8 text-sm text-red-600">{error}</p>
      ) : accountGroups.map(({ title, accounts }) => (
        <div key={title} className="border-t border-slate-100 dark:border-slate-700">
          <h4 className="px-6 py-4 text-base font-bold text-slate-900 dark:text-slate-100">{title} ({accounts.length})</h4>
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-900/40 dark:text-slate-400">
              <tr>
                <th className="px-6 py-3">User</th>
                <th className="px-4 py-3">Plan</th>
                <th className="px-4 py-3">Scheduled</th>
                <th className="px-4 py-3">Campaigns</th>
                <th className="px-4 py-3">Rules</th>
                <th className="px-4 py-3">Audience</th>
                <th className="px-4 py-3">AI messages</th>
                <th className="px-4 py-3">Last sign-in</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {accounts.map((item) => (
                <tr key={item.uid}>
                  <td className="px-6 py-4">
                    <p className="font-semibold text-slate-900 dark:text-slate-100">{item.email || item.displayName || 'No email'}</p>
                    <p className="mt-1 max-w-64 truncate text-xs text-slate-400" title={item.uid}>{item.businessName || item.uid}</p>
                  </td>
                  <td className="px-4 py-4">
                    {activePaidPlanLabel(item.subscription) ? (
                      <span className="inline-flex rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
                        {activePaidPlanLabel(item.subscription)}
                      </span>
                    ) : (
                      <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-500 dark:bg-slate-700 dark:text-slate-300">Free</span>
                    )}
                  </td>
                  <td className="px-4 py-4">{item.dataCounts.scheduled_posts || 0}</td>
                  <td className="px-4 py-4">{item.dataCounts.campaigns || 0}</td>
                  <td className="px-4 py-4">{item.dataCounts.reply_rules || 0}</td>
                  <td className="px-4 py-4">{item.dataCounts.audience_activity || 0}</td>
                  <td className="px-4 py-4">{item.agentMessageCount || 0}</td>
                  <td className="px-4 py-4 text-xs text-slate-500">{item.lastSignInAt ? new Date(item.lastSignInAt).toLocaleString() : '—'}</td>
                  <td className="px-4 py-4">
                    <button
                      type="button"
                      onClick={() => setPlanTarget(item)}
                      className="whitespace-nowrap rounded-lg border border-brand-300 px-3 py-1.5 text-xs font-bold text-brand-700 hover:bg-brand-50 dark:border-slate-600 dark:text-brand-400 dark:hover:bg-slate-700"
                    >
                      Set plan
                    </button>
                  </td>
                </tr>
              ))}
              {accounts.length === 0 && (
                <tr><td colSpan={9} className="px-6 py-6 text-center text-slate-500 dark:text-slate-400">No {title.toLowerCase()} found.</td></tr>
              )}
            </tbody>
            </table>
          </div>
        </div>
      ))}
      {planTarget && (
        <SetPlanModal
          user={planTarget}
          onClose={() => setPlanTarget(null)}
          onSaved={() => { setPlanTarget(null); void loadUsers(); }}
        />
      )}
    </section>
  );
};

const SetPlanModal: React.FC<{ user: AdminUserSummary; onClose: () => void; onSaved: () => void }> = ({ user, onClose, onSaved }) => {
  const [planId, setPlanId] = useState<'starter' | 'pro' | 'business'>('starter');
  const [months, setMonths] = useState(1);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    if (!auth.currentUser) return;
    setSaving(true);
    setError('');
    try {
      const periodStart = new Date();
      const periodEnd = new Date(periodStart);
      periodEnd.setMonth(periodEnd.getMonth() + months);
      const idToken = await auth.currentUser.getIdToken();
      const response = await fetch('/api/config/check?action=admin-set-subscription', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ uid: user.uid, planId, periodStart: periodStart.toISOString(), periodEnd: periodEnd.toISOString() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not activate this plan.');
      onSaved();
    } catch (saveError: any) {
      setError(saveError?.message || 'Could not activate this plan.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => !saving && onClose()} />
      <div className="relative w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl dark:bg-slate-800">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold text-slate-950 dark:text-slate-100">Set plan</h3>
            <p className="mt-1 max-w-64 truncate text-sm text-slate-500 dark:text-slate-400">{user.email || user.uid}</p>
          </div>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close" className="rounded-xl p-1.5 hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-slate-700">
            <X className="h-5 w-5 text-slate-400" />
          </button>
        </div>

        <label className="mt-5 block text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Plan</label>
        <div className="mt-2 grid grid-cols-3 gap-2">
          {(['starter', 'pro', 'business'] as const).map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setPlanId(option)}
              aria-pressed={planId === option}
              className={`rounded-lg border px-3 py-2 text-sm font-bold capitalize ${planId === option ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 text-slate-700 dark:border-slate-600 dark:text-slate-200'}`}
            >
              {option}
            </button>
          ))}
        </div>

        <label className="mt-5 block text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Duration</label>
        <div className="mt-2 grid grid-cols-3 gap-2">
          {PLAN_DURATIONS.map((option) => (
            <button
              key={option.months}
              type="button"
              onClick={() => setMonths(option.months)}
              aria-pressed={months === option.months}
              className={`rounded-lg border px-3 py-2 text-sm font-bold ${months === option.months ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 text-slate-700 dark:border-slate-600 dark:text-slate-200'}`}
            >
              {option.label}
            </button>
          ))}
        </div>

        {error && <p role="alert" className="mt-4 text-sm text-red-600">{error}</p>}

        <button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          className="mt-6 flex w-full items-center justify-center gap-2 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-brand-700 disabled:opacity-50"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Activate {PAID_PLAN_LABELS[planId]}
        </button>
      </div>
    </div>
  );
};

interface AppCollectionSummary {
  name: string;
  count: number;
  previewable: boolean;
}

interface AppDataRow {
  id: string;
  data: Record<string, unknown>;
}

const fetchAdminData = async (collectionName?: string, cursor?: string) => {
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Admin sign-in required.');
  const token = await currentUser.getIdToken();
  const params = new URLSearchParams({ action: 'admin-data' });
  if (collectionName) params.set('collection', collectionName);
  if (cursor) params.set('cursor', cursor);
  const response = await fetch(`/api/config/check?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Could not load app data.');
  return data;
};

const AdminDataExplorerPanel: React.FC = () => {
  const { isAdmin, checking } = useIsAdmin();
  const requestId = useRef(0);
  const [collections, setCollections] = useState<AppCollectionSummary[]>([]);
  const [selected, setSelected] = useState('users');
  const [rows, setRows] = useState<AppDataRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingRows, setLoadingRows] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (checking || !isAdmin) return;
    let active = true;
    const load = async () => {
      try {
        const [overview, firstPage] = await Promise.all([fetchAdminData(), fetchAdminData('users')]);
        if (!active) return;
        setCollections(Array.isArray(overview.collections) ? overview.collections : []);
        setRows(Array.isArray(firstPage.rows) ? firstPage.rows : []);
        setNextCursor(firstPage.nextCursor || null);
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : 'Could not load app data.');
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [checking, isAdmin]);

  const openCollection = async (name: string, cursor?: string) => {
    const currentRequest = ++requestId.current;
    setLoadingRows(true);
    setError('');
    try {
      const page = await fetchAdminData(name, cursor);
      if (currentRequest !== requestId.current) return;
      setSelected(name);
      setRows((current) => cursor ? [...current, ...(page.rows || [])] : (page.rows || []));
      setNextCursor(page.nextCursor || null);
    } catch (caught) {
      if (currentRequest === requestId.current) setError(caught instanceof Error ? caught.message : 'Could not load app data.');
    } finally {
      if (currentRequest === requestId.current) setLoadingRows(false);
    }
  };

  if (checking || !isAdmin) return null;
  return <section className="rounded-lg border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
    <div className="border-b border-slate-100 px-6 py-4 dark:border-slate-700">
      <h3 className="text-lg font-bold text-slate-950 dark:text-slate-100">App Data Explorer</h3>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Firestore collections and document counts. Credential collections are count-only; fields containing secrets are hidden in previews.</p>
    </div>
    {loading ? <div className="flex justify-center p-10"><Loader2 className="h-5 w-5 animate-spin text-brand-400" /></div> : <>
      <div className="flex flex-wrap gap-2 border-b border-slate-100 p-5 dark:border-slate-700">
        {collections.map((item) => <button
          key={item.name} type="button" disabled={!item.previewable || loadingRows}
          onClick={() => void openCollection(item.name)}
          aria-pressed={item.name === selected}
          title={item.previewable ? `${item.count} documents` : 'Count only: this collection may contain credentials or internal data'}
          className={`rounded-lg border px-3 py-2 text-xs font-semibold ${item.name === selected ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 text-slate-700 dark:border-slate-600 dark:text-slate-200'} disabled:cursor-not-allowed disabled:opacity-50`}
        >{item.name} ({item.count}){!item.previewable ? ' · count only' : ''}</button>)}
      </div>
      {error && <p role="alert" className="px-6 py-3 text-sm text-red-600">{error}</p>}
      <div className="overflow-x-auto">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-900/40 dark:text-slate-400"><tr><th className="px-6 py-3">Document ID</th><th className="px-4 py-3">Data preview</th></tr></thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
            {rows.map((row) => <tr key={`${selected}-${row.id}`}>
              <td className="max-w-56 break-all px-6 py-4 align-top font-mono text-xs">{row.id}</td>
              <td className="px-4 py-4"><pre className="max-h-64 max-w-3xl overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-50 p-3 text-xs text-slate-700 dark:bg-slate-900 dark:text-slate-200">{JSON.stringify(row.data, null, 2)}</pre></td>
            </tr>)}
            {rows.length === 0 && <tr><td colSpan={2} className="px-6 py-6 text-center text-slate-500">No documents in this collection.</td></tr>}
          </tbody>
        </table>
      </div>
      {nextCursor && <div className="p-5"><button type="button" disabled={loadingRows} onClick={() => void openCollection(selected, nextCursor)} className="rounded-lg border border-brand-300 px-4 py-2 text-sm font-semibold text-brand-700 disabled:opacity-50 dark:text-brand-300">{loadingRows ? 'Loading...' : 'Load more'}</button></div>}
    </>}
  </section>;
};

// Quick-access entry point to "which emails have already signed up" without
// digging through the full Admin User Data table below -- reuses the same
// admin-users endpoint, just narrowed to the one field this button is for.
const UsedEmailsButton: React.FC = () => {
  const { isAdmin, checking } = useIsAdmin();
  const [open, setOpen] = useState(false);
  const [emails, setEmails] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const loadEmails = async () => {
    if (!auth.currentUser) return;
    setLoading(true);
    setError('');
    try {
      const idToken = await auth.currentUser.getIdToken();
      const response = await fetch('/api/config/check?action=admin-users', {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not load emails.');
      const users: AdminUserSummary[] = Array.isArray(data.users) ? data.users : [];
      // listUsers() returns one row per Firebase Auth UID, and the same email
      // can end up on more than one UID (e.g. a deleted-and-recreated account,
      // or a second identity that was never linked) -- dedupe by lowercased
      // email so this quick view answers "which emails" rather than "how many
      // sign-in records".
      const rawEmails = users.map((u) => u.email).filter((email): email is string => !!email);
      const seen = new Set<string>();
      const uniqueEmails = rawEmails.filter((email) => {
        const key = email.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }).sort((a, b) => a.localeCompare(b));
      setEmails(uniqueEmails);
    } catch (loadError: any) {
      setError(loadError?.message || 'Could not load emails.');
    } finally {
      setLoading(false);
    }
  };

  const handleOpen = () => {
    setOpen(true);
    setCopied(false);
    void loadEmails();
  };

  const copyAllEmails = async () => {
    try {
      await navigator.clipboard.writeText(emails.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be blocked by the browser -- the list is still
      // visible on screen, so this is a convenience, not the only way out.
    }
  };

  if (checking || !isAdmin) return null;

  return (
    <>
      <button
        type="button"
        onClick={handleOpen}
        className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-brand-700"
      >
        <Mail className="h-4 w-4" /> View Registered Emails / មើល Email អ្នកប្រើប្រាស់
      </button>
      <AnimatePresence>
        {open && (
          <div className="fixed inset-0 z-[150] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setOpen(false)}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 16 }}
              className="relative flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-3xl bg-white shadow-2xl dark:bg-slate-800"
            >
              <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-6 py-4 dark:border-slate-700">
                <div>
                  <h3 className="text-lg font-bold text-slate-950 dark:text-slate-100">Registered Emails / Email អ្នកប្រើប្រាស់</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">{loading ? 'Loading…' : `${emails.length} email${emails.length === 1 ? '' : 's'}`}</p>
                </div>
                <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="rounded-xl p-2 hover:bg-slate-100 dark:hover:bg-slate-700">
                  <X className="h-5 w-5 text-slate-400" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto px-6 py-4">
                {loading ? (
                  <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-brand-400" /></div>
                ) : error ? (
                  <p className="text-sm text-red-600">{error}</p>
                ) : emails.length === 0 ? (
                  <p className="text-sm text-slate-500 dark:text-slate-400">No registered emails found.</p>
                ) : (
                  <ul className="space-y-2">
                    {emails.map((email, index) => (
                      <li key={`${email}-${index}`} className="truncate rounded-xl bg-slate-50 px-4 py-2.5 text-sm text-slate-800 dark:bg-slate-900/40 dark:text-slate-200">
                        {email}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {!loading && !error && emails.length > 0 && (
                <div className="border-t border-slate-100 px-6 py-4 dark:border-slate-700">
                  <button
                    type="button"
                    onClick={copyAllEmails}
                    className="inline-flex items-center gap-2 rounded-lg border border-brand-300 px-4 py-2.5 text-sm font-bold text-brand-700 dark:border-slate-600 dark:text-brand-400"
                  >
                    <Copy className="h-4 w-4" /> {copied ? 'Copied!' : 'Copy all emails'}
                  </button>
                </div>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </>
  );
};

interface AuditLogEntry {
  id: string;
  action: string;
  actorUid?: string | null;
  actorLabel?: string | null;
  meta?: DocumentData;
  createdAt?: { toDate: () => Date };
}

const ACTION_LABELS: Record<string, string> = {
  telegram_manual_reply: 'Sent a manual Telegram CRM reply',
  tiktok_publish_photo: 'Published a TikTok photo post',
  tiktok_publish_video: 'Published a TikTok video post',
  telegram_cron_run: 'Scheduled Telegram poster ran',
  admin_backup_downloaded: 'Downloaded an administrator data backup',
  admin_backup_restored: 'Restored data from an administrator backup',
  scheduled_post_status_updated: 'Updated a scheduled post status',
  scheduled_post_deleted: 'Deleted a scheduled post',
  scheduled_post_retried: 'Retried a failed scheduled post',
  reply_rule_created: 'Created a Smart Reply rule',
  reply_rule_deleted: 'Deleted a Smart Reply rule',
  automation_status_changed: 'Changed Social Automation status',
  scheduled_post_created: 'Created a scheduled post',
  audience_activity_trained: 'Trained scheduler audience activity',
  business_profile_updated: 'Updated a business profile',
  admin_subscription_set: 'Activated a paid plan for a user',
};

const AuditLogPanel: React.FC = () => {
  const { isAdmin, checking } = useIsAdmin();
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (checking || !isAdmin) {
      setLoading(false);
      return;
    }
    const q = query(collection(db, 'audit_logs'), orderBy('createdAt', 'desc'), limit(20));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      setLogs(snapshot.docs.map((d) => ({ id: d.id, ...d.data() })) as AuditLogEntry[]);
      setLoading(false);
    }, (error) => {
      console.error('Audit log listener error:', error);
      setLoading(false);
    });
    return () => unsubscribe();
  }, [checking, isAdmin]);

  return (
    <section className="rounded-lg border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <div className="border-b border-slate-100 px-6 py-4 flex items-center gap-2 dark:border-slate-700">
        <Activity className="h-5 w-5 text-brand-700 dark:text-brand-400" />
        <h3 className="text-lg font-bold text-slate-950 dark:text-slate-100">Recent Activity</h3>
      </div>
      {checking || loading ? (
        <div className="flex justify-center p-10">
          <Loader2 className="h-5 w-5 animate-spin text-brand-400" />
        </div>
      ) : !isAdmin ? (
        <div className="flex items-center gap-3 px-6 py-8 text-sm text-slate-500 dark:text-slate-400">
          <ShieldAlert className="h-5 w-5 text-amber-500 shrink-0" />
          Admin access required to view the audit log.
        </div>
      ) : logs.length === 0 ? (
        <p className="px-6 py-8 text-sm text-slate-500 dark:text-slate-400">
          No audited actions yet — this fills in as Telegram replies, TikTok publishes, and cron runs happen.
        </p>
      ) : (
        <div className="divide-y divide-slate-100 dark:divide-slate-700">
          {logs.map((entry) => (
            <div key={entry.id} className="flex items-center justify-between gap-4 px-6 py-3 text-sm">
              <div>
                <p className="font-semibold text-slate-900 dark:text-slate-100">
                  {ACTION_LABELS[entry.action] || entry.action}
                </p>
                <p className="text-xs text-slate-400 dark:text-slate-400">
                  {entry.actorLabel || entry.actorUid || 'unknown actor'}
                </p>
              </div>
              <span className="shrink-0 text-xs text-slate-400 dark:text-slate-400">
                {entry.createdAt?.toDate ? entry.createdAt.toDate().toLocaleString() : '—'}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};

export default SecurityCenter;
