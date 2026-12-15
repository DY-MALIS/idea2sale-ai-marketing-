import React, { useEffect, useState } from 'react';
import {
  PenTool,
  Calendar,
  BarChart3,
  ChartNoAxesCombined,
  Settings,
  LogOut,
  ImageIcon,
  Video as VideoIcon,
  Music2,
  TrendingUp,
  Bot,
  ShieldCheck,
  CreditCard,
  Users,
  MessagesSquare,
  Send,
  ScanSearch,
  Bookmark,
  BookOpen,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import { TabType } from '../types';
import { cn } from '../lib/utils';
import { useLanguage } from '../contexts/LanguageContext';
import { useAuth } from '../contexts/AuthContext';
import { getLatestBusinessBranding, type BusinessBranding } from '../lib/businessBranding';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { isStableGuestUid } from '../lib/guestIdentity';
import { telegramChannelLinkFromProfile } from '../../shared/telegramDestination.js';
import { useIsAdmin } from '../hooks/useIsAdmin';

interface SidebarProps {
  activeTab: TabType;
  setActiveTab: (tab: TabType) => void;
  onLogout: () => void;
  onOpenBusinessProfile: () => void;
  isOpen: boolean;
  onClose: () => void;
}

const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  setActiveTab,
  onLogout,
  onOpenBusinessProfile,
  isOpen,
  onClose,
}) => {
  const { t, language } = useLanguage();
  const { user, isDemoMode } = useAuth();
  const { isAdmin } = useIsAdmin();
  const [branding, setBranding] = useState<BusinessBranding | null>(null);

  useEffect(() => {
    let cancelled = false;
    let requestId = 0;
    setBranding(null);
    const load = () => {
      const currentRequest = ++requestId;
      return getLatestBusinessBranding(user, isDemoMode).then((profile) => {
        if (!cancelled && currentRequest === requestId) setBranding(profile);
      });
    };
    void load();
    window.addEventListener('business-profile-updated', load);
    const unsubscribe = user && !isDemoMode
      ? onSnapshot(doc(db, 'business_profiles', user.uid), () => { void load(); })
      : null;
    return () => { cancelled = true; window.removeEventListener('business-profile-updated', load); unsubscribe?.(); };
  }, [user?.uid, isDemoMode]);

  const handleTabChange = (tab: TabType) => {
    setActiveTab(tab);
    onClose();
  };

  const sections = [
    {
      title: t('researchStrategy'),
      items: [
        { id: 'ai-agent', label: 'AI Agent', icon: Bot },
        { id: 'facebook-scanner', label: t('facebookScannerLabel'), icon: ScanSearch },
      ]
    },
    {
      title: t('creativeStudio'),
      items: [
        { id: 'copywriter', label: t('copywriterLabel'), icon: PenTool },
        { id: 'poster-gen', label: t('posterLabel'), icon: ImageIcon },
        { id: 'video-voice', label: t('videoVoiceLabel'), icon: VideoIcon },
        { id: 'song', label: language === 'km' ? 'បទចម្រៀង AI' : 'AI Song', icon: Music2 },
      ]
    },
    {
      title: t('growthAutomation'),
      items: [
        { id: 'scheduler', label: t('schedulerLabel'), icon: Calendar },
        { id: 'ads-manager', label: t('adsManagerLabel'), icon: TrendingUp },
        { id: 'tiktok', label: t('tiktokLabel'), icon: BarChart3 },
        { id: 'crm', label: t('crmLabel'), icon: Users },
        { id: 'saved-leads', label: t('savedLeadsLabel'), icon: Bookmark },
        { id: 'automation', label: t('automationLabel'), icon: MessagesSquare },
      ]
    },
    {
      title: language === 'km' ? 'គណនី' : 'Account',
      items: [
        { id: 'billing', label: language === 'km' ? 'កញ្ចប់ និងតម្លៃ' : 'Plans & Pricing', icon: CreditCard },
      ]
    },
    {
      title: 'Admin',
      items: [
        { id: 'usage-dashboard', label: language === 'km' ? 'របាយការណ៍ប្រើប្រាស់' : 'Usage Dashboard', icon: ChartNoAxesCombined },
        { id: 'security-center', label: 'Security Center', icon: ShieldCheck },
      ]
    }
  ];

  return (
    <aside
      id="app-navigation"
      aria-label="Main navigation"
      className={cn(
        "fixed inset-y-0 left-0 z-[120] flex h-[100dvh] w-[min(19rem,calc(100vw-4rem))] flex-col overflow-y-auto border-r border-orange-300/15 bg-[#15152d] text-white/85 shadow-2xl backdrop-blur-xl transition-transform duration-300 ease-out dark:border-orange-300/15 dark:bg-[#101327] dark:text-white/85 lg:z-50 lg:w-72 lg:translate-x-0",
        isOpen ? "translate-x-0" : "-translate-x-full"
      )}
    >
      <div className="flex items-center justify-between gap-3 border-b border-white/10 px-5 pb-5 pt-[max(1.25rem,env(safe-area-inset-top))] lg:p-7">
        <h1 className="min-w-0 text-lg font-display font-bold text-white flex items-center gap-3 lg:text-2xl">
          <div className="h-10 w-10 shrink-0 overflow-hidden rounded-xl bg-white shadow-lg shadow-brand-500/20 ring-1 ring-white/40 lg:h-12 lg:w-12 lg:rounded-2xl">
            <img
              src={branding?.logoDataUrl || '/favicon.svg'}
              alt={branding?.businessName ? `${branding.businessName} logo` : 'aime.angkorgate icon'}
              className="h-full w-full object-cover"
            />
          </div>
          <span className="truncate tracking-tight">{branding?.businessName || 'aime.angkorgate'}</span>
        </h1>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close navigation"
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-white/15 bg-white/10 text-white hover:bg-white/20 lg:hidden"
        >
          <X size={22} aria-hidden="true" />
        </button>
      </div>

      <nav className="flex-1 px-3 space-y-6 pb-6 lg:px-4 lg:space-y-8 lg:pb-8">
        {sections.filter((section) => section.title !== 'Admin' || (isAdmin && !isDemoMode)).map((section) => (
          <div key={section.title} className="space-y-2">
            <div className="px-4 mb-2">
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-orange-200/65">{section.title}</p>
            </div>
            {section.items.map((item) => (
              <motion.button
                key={item.id}
                whileTap={{ scale: 0.98 }}
                onClick={() => handleTabChange(item.id as TabType)}
                className={cn(
                  "w-full flex items-center gap-3 px-4 py-3 rounded-2xl transition-all duration-300 group relative overflow-hidden",
                  activeTab === item.id
                    ? "bg-gradient-to-r from-orange-500/25 to-orange-500/5 text-white ring-1 ring-inset ring-orange-300/25"
                    : "text-white/75 hover:bg-white/8 hover:text-white dark:text-white/75 dark:hover:bg-white/8"
                )}
              >
                {activeTab === item.id && (
                  <motion.div
                    layoutId="active-pill"
                    className="absolute left-0 w-1 h-6 bg-orange-300 rounded-r-full"
                  />
                )}
                <div className={cn(
                  "transition-colors duration-300",
                  activeTab === item.id ? "text-orange-300" : "text-orange-200/60 group-hover:text-orange-200 dark:text-orange-200/60 dark:group-hover:text-orange-200"
                )}>
                  {item.id === 'tiktok' ? (
                    <svg viewBox="0 0 24 24" className="w-4 h-4 fill-current" xmlns="http://www.w3.org/2000/svg">
                      <path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.06 3.42-.01 6.83-.02 10.25-.17 4.14-4.23 7.25-8.26 6.5-3.94-.73-6.47-5.11-4.67-8.73 1.14-2.2 3.86-3.54 6.32-3.14.05 1.58 0 3.16 0 4.74-1.57-.14-3.29.35-4.23 1.71-.96 1.39-.64 3.55.75 4.53 1.38.97 3.56.64 4.53-.75.28-.38.39-.84.41-1.3.02-3.58 0-7.17.01-10.75 0-2.87 0-5.74 0-8.61z"/>
                    </svg>
                  ) : (
                    <item.icon size={18} />
                  )}
                </div>
                <span className="text-sm font-medium">{item.label}</span>
              </motion.button>
            ))}
          </div>
        ))}
      </nav>

      <div className="p-6 space-y-2">
        <motion.button
          whileTap={{ scale: 0.98 }}
          onClick={() => handleTabChange('help')}
          className={cn(
            "flex min-h-11 w-full items-center gap-3 rounded-xl border px-4 py-3 text-sm font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-300",
            activeTab === 'help'
              ? "border-orange-300/40 bg-white/10 text-white"
              : "border-orange-300/25 bg-white/5 text-orange-100 hover:bg-white/10"
          )}
        >
          <BookOpen size={18} aria-hidden="true" />
          <span>{language === 'km' ? 'មេរៀនប្រើប្រាស់' : 'How to use AIME'}</span>
        </motion.button>
        <a
          href="https://t.me/malis7171"
          target="_blank"
          rel="noopener noreferrer"
          onClick={onClose}
          className="flex min-h-11 items-center gap-3 rounded-xl border border-orange-300/25 bg-white/5 px-4 py-3 text-sm font-semibold text-orange-100 transition hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-300"
        >
          <Send size={18} aria-hidden="true" />
          <span>{language === 'km' ? 'មានចម្ងល់? សួរតាម Telegram' : 'Questions? Ask on Telegram'}</span>
        </a>
        <div className="bg-gradient-to-br from-[#493047] to-[#241a39] p-4 rounded-2xl border border-orange-300/25 mb-6 shadow-lg shadow-black/20">
          <p className="text-xs font-bold text-brand-200 dark:text-brand-300 uppercase tracking-wider mb-1">Pro Plan</p>
          <p className="text-[10px] text-brand-100/70 dark:text-slate-400 mb-3">{t('planProSubtitle')}</p>
          <button
            type="button"
            onClick={() => handleTabChange('billing')}
            className="w-full py-2 bg-crab-shell hover:bg-red-700 dark:bg-brand-600 dark:hover:bg-brand-500 text-white text-[10px] font-bold rounded-lg transition-all"
          >
            {t('upgradeNow')}
          </button>
        </div>

        {branding?.telegramBotUsername ? <motion.a
          whileTap={{ scale: 0.98 }}
          href={`https://t.me/${branding.telegramBotUsername}`}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onClose}
          className="w-full flex items-center gap-3 px-4 py-3 text-brand-300/70 hover:bg-white/5 hover:text-white dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-brand-300 rounded-xl transition-all"
        >
          <Bot size={18} />
          <span className="text-sm font-medium">{t('openTelegramBot')}</span>
        </motion.a> : null}
        {telegramChannelLinkFromProfile(branding?.telegramChannelUrl) ? <motion.a
          whileTap={{ scale: 0.98 }}
          href={telegramChannelLinkFromProfile(branding?.telegramChannelUrl)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onClose}
          className="w-full flex items-center gap-3 px-4 py-3 text-brand-300/70 hover:bg-white/5 hover:text-white dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-brand-300 rounded-xl transition-all"
        >
          <Send size={18} />
          <span className="text-sm font-medium">{t('openTelegramChannel')}</span>
        </motion.a> : null}
        <motion.button
          whileTap={{ scale: 0.98 }}
          onClick={() => {
            onOpenBusinessProfile();
            onClose();
          }}
          className="w-full flex items-center gap-3 px-4 py-3 text-brand-300/70 hover:bg-white/5 hover:text-white dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-brand-300 rounded-xl transition-all"
        >
          <Settings size={18} />
          <span className="text-sm font-medium">{t('settings')}</span>
        </motion.button>
        <div className="mx-3 my-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-left">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-brand-300/70 dark:text-slate-400">Signed in as</p>
          <p className="truncate text-xs font-medium text-white dark:text-slate-100" title={user?.email || user?.displayName || user?.uid || 'Demo mode'}>{user?.email || user?.displayName || user?.uid || 'Demo mode'}</p>
        </div>
        {user && isStableGuestUid(user.uid) && (
          <p className="mx-3 mb-2 text-xs leading-relaxed text-amber-200">
            {language === 'km'
              ? 'បើចេញពី Guest នេះ អ្នកមិនអាចចូលមកយកទិន្នន័យនេះវិញបានទេ។'
              : 'Logging out of this Guest account ends access to its data.'}
          </p>
        )}
        <motion.button
          whileTap={{ scale: 0.98 }}
          onClick={() => {
            onClose();
            onLogout();
          }}
          className="w-full flex items-center gap-3 px-4 py-3 text-red-300 hover:bg-red-500/10 rounded-xl transition-all"
        >
          <LogOut size={18} />
          <span className="text-sm font-medium">{t('logout')}</span>
        </motion.button>
      </div>
    </aside>
  );
};

export default Sidebar;
