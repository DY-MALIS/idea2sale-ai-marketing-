import { lazy, Suspense, useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Info, ExternalLink, Copy, Settings, Globe, Languages, Check, Menu } from 'lucide-react';
import { cn } from './lib/utils';
import Sidebar from './components/Sidebar';
const Copywriter = lazy(() => import('./components/Copywriter'));
const PosterGen = lazy(() => import('./components/PosterGen'));
const VideoVoice = lazy(() => import('./components/VideoVoice'));
const SongCreator = lazy(() => import('./components/SongCreator'));
const TikTokAnalytics = lazy(() => import('./components/TikTokAnalytics'));
const ProductResearch = lazy(() => import('./components/ProductResearch'));
const AdsManager = lazy(() => import('./components/AdsManager'));
const SchedulerHub = lazy(() => import('./components/SchedulerHub'));
const AIAgent = lazy(() => import('./components/AIAgent'));
const CRM = lazy(() => import('./components/CRM'));
const SavedLeads = lazy(() => import('./components/SavedLeads'));
const Automation = lazy(() => import('./components/Automation'));
import Auth from './components/Auth';
import LegalPage from './components/LegalPage';
const SecurityCenter = lazy(() => import('./components/SecurityCenter'));
const UsageDashboard = lazy(() => import('./components/UsageDashboard'));
const BillingPage = lazy(() => import('./components/BillingPage'));
const FacebookScanner = lazy(() => import('./components/FacebookScanner'));
const HelpGuide = lazy(() => import('./components/HelpGuide'));
import BusinessProfile from './components/BusinessProfile';
import ErrorBoundary from './components/ErrorBoundary';
import { CreativeAutomationRequest, ScheduleHandoffRequest, TabType } from './types';
import { useLanguage } from './contexts/LanguageContext';
import { useAuth } from './contexts/AuthContext';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from './lib/firebase';
import { getLatestBusinessBranding, type BusinessBranding } from './lib/businessBranding';

export default function App() {
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  const reviewTarget = new URLSearchParams(window.location.search).get('review');
  const isTikTokReviewMode = pathname === '/tiktok-review' || reviewTarget === 'tiktok';
  const [activeTab, setActiveTab] = useState<TabType>(
    isTikTokReviewMode ? 'video-voice' : 'ai-agent'
  );
  const [openedCreativeTabs, setOpenedCreativeTabs] = useState(() => new Set<TabType>(
    isTikTokReviewMode ? ['video-voice'] : []
  ));
  const [hasOpenedScheduler, setHasOpenedScheduler] = useState(false);
  const { user, isDemoMode, loading: authLoading, setDemoMode, logout } = useAuth();
  const accountKey = user?.uid ?? (isDemoMode ? 'demo' : 'signed-out');
  const [configInfo, setConfigInfo] = useState<any>(null);
  const [showLanguageMenu, setShowLanguageMenu] = useState(false);
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);
  const [showBusinessProfile, setShowBusinessProfile] = useState(false);
  const [creativeAutomation, setCreativeAutomation] = useState<{ owner: string; request: CreativeAutomationRequest } | null>(null);
  const [scheduleHandoff, setScheduleHandoff] = useState<{ owner: string; request: ScheduleHandoffRequest } | null>(null);
  const [activeBusiness, setActiveBusiness] = useState<BusinessBranding | null>(null);

  const { language, setLanguage, t } = useLanguage();

  useEffect(() => {
    let cancelled = false;
    let requestId = 0;
    setActiveBusiness(null);
    const refreshBusiness = () => {
      const currentRequest = ++requestId;
      void getLatestBusinessBranding(user, isDemoMode).then((profile) => {
        if (!cancelled && currentRequest === requestId) setActiveBusiness(profile);
      });
    };
    if (user || isDemoMode) refreshBusiness();
    window.addEventListener('business-profile-updated', refreshBusiness);
    const unsubscribe = user && !isDemoMode
      ? onSnapshot(doc(db, 'business_profiles', user.uid), refreshBusiness)
      : null;
    return () => { cancelled = true; window.removeEventListener('business-profile-updated', refreshBusiness); unsubscribe?.(); };
  }, [user?.uid, isDemoMode]);

  useEffect(() => {
    if (activeTab !== 'poster-gen' && activeTab !== 'video-voice' && activeTab !== 'song') return;
    setOpenedCreativeTabs((current) => {
      if (current.has(activeTab)) return current;
      const next = new Set(current);
      next.add(activeTab);
      return next;
    });
  }, [activeTab]);

  // Keep an unfinished scheduling form (including handed-off generated media)
  // alive when the user briefly visits another tab. Unmounting SchedulerHub
  // used to discard the draft as soon as navigation changed.
  useEffect(() => {
    if (activeTab === 'scheduler') setHasOpenedScheduler(true);
  }, [activeTab]);

  useEffect(() => {
    if (isTikTokReviewMode && !user && !isDemoMode) {
      setDemoMode(true);
    }
  }, [isTikTokReviewMode, isDemoMode, setDemoMode, user]);

  useEffect(() => {
    const handleContextmenu = (e: MouseEvent) => {
      e.preventDefault();
    };
    document.addEventListener('contextmenu', handleContextmenu);
    return () => {
      document.removeEventListener('contextmenu', handleContextmenu);
    };
  }, []);

  useEffect(() => {
    if (!isMobileNavOpen) return;

    const previousOverflow = document.body.style.overflow;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsMobileNavOpen(false);
    };

    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isMobileNavOpen]);

  const effectivelyAuthenticated = !!user || isDemoMode;
  const isPublicHome = pathname === '/' || pathname === '/about';

  const handleCreativeAutomation = (request: CreativeAutomationRequest) => {
    setCreativeAutomation({ owner: accountKey, request });
    setActiveTab(request.kind === 'video' ? 'video-voice' : 'poster-gen');
  };

  const consumeCreativeAutomation = (requestId: string) => {
    setCreativeAutomation((current) => current?.request.id === requestId ? null : current);
  };

  const handleScheduleHandoff = (request: ScheduleHandoffRequest) => {
    setScheduleHandoff({ owner: accountKey, request });
    setActiveTab('scheduler');
  };

  const consumeScheduleHandoff = (requestId: string) => {
    setScheduleHandoff((current) => current?.request.id === requestId ? null : current);
  };

  const renderContent = () => {
    switch (activeTab) {
      case 'copywriter': return <Copywriter />;
      // poster-gen and video-voice are rendered persistently below, not here — see
      // the comment above that block for why.
      case 'poster-gen': return null;
      case 'video-voice': return null;
      case 'song': return null;
      case 'tiktok': return <TikTokAnalytics />;
      case 'product-research': return <ProductResearch />;
      case 'ads-manager': return <AdsManager />;
      // SchedulerHub is rendered persistently below so unfinished schedules
      // survive tab changes, just like generated Poster/Video state.
      case 'scheduler': return null;
      case 'ai-agent': return <AIAgent onCreativeAutomation={handleCreativeAutomation} />;
      case 'crm': return <CRM />;
      case 'saved-leads': return <SavedLeads />;
      case 'automation': return <Automation />;
      case 'security-center': return <SecurityCenter />;
      case 'usage-dashboard': return <UsageDashboard />;
      case 'billing': return <BillingPage />;
      case 'facebook-scanner': return <FacebookScanner onCreativeAutomation={handleCreativeAutomation} />;
      case 'help': return <HelpGuide />;
      default: return <Copywriter />;
    }
  };

  useEffect(() => {
    if (effectivelyAuthenticated) {
      fetch('/api/config/check')
        .then(res => res.json())
        .then(data => setConfigInfo(data))
        .catch(err => console.error("Config check failed", err));
    }
  }, [effectivelyAuthenticated]);

  if (pathname === '/terms-of-service') {
    return <LegalPage type="terms" />;
  }

  if (pathname === '/privacy-policy') {
    return <LegalPage type="privacy" />;
  }

  if (pathname === '/pricing') {
    return <div className="min-h-screen bg-mesh font-sans">
      <nav aria-label="Pricing navigation" className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 pt-5">
        <a href="/" className="font-bold text-brand-700 hover:underline dark:text-brand-300">aime.angkorgate</a>
        <button type="button" onClick={() => {
          const nextLanguage = language === 'km' ? 'en' : 'km';
          setLanguage(nextLanguage);
          const url = new URL(window.location.href);
          url.searchParams.set('lang', nextLanguage);
          window.history.replaceState(null, '', url);
        }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
          {language === 'km' ? 'English' : 'ភាសាខ្មែរ'}
        </button>
      </nav>
      <Suspense fallback={<div className="p-10 text-center text-slate-500">{t('processing')}</div>}>
        <BillingPage />
      </Suspense>
    </div>;
  }

  if (pathname === '/help') {
    return <div className="min-h-screen bg-mesh font-sans">
      <nav aria-label="Help navigation" className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 pt-5">
        <a href="/" className="font-bold text-brand-700 hover:underline dark:text-brand-300">aime.angkorgate</a>
        <button type="button" onClick={() => {
          const nextLanguage = language === 'km' ? 'en' : 'km';
          setLanguage(nextLanguage);
          const url = new URL(window.location.href);
          url.searchParams.set('lang', nextLanguage);
          window.history.replaceState(null, '', url);
        }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
          {language === 'km' ? 'English' : 'ភាសាខ្មែរ'}
        </button>
      </nav>
      <div className="mx-auto max-w-6xl px-4 py-8">
        <Suspense fallback={<div className="p-10 text-center text-slate-500">{t('processing')}</div>}>
          <HelpGuide />
        </Suspense>
      </div>
    </div>;
  }

  return (
    <div className="flex flex-col min-h-screen font-sans bg-mesh overflow-x-hidden">
      {/* Top Header with Language Switcher - Always Visible */}
      {effectivelyAuthenticated && !isPublicHome && (
        <motion.button
          whileTap={{ scale: 0.95 }}
          type="button"
          onClick={() => {
            setShowLanguageMenu(false);
            setIsMobileNavOpen(true);
          }}
          aria-label="Open navigation"
          aria-controls="app-navigation"
          aria-expanded={isMobileNavOpen}
          className="fixed left-3 top-[max(0.75rem,env(safe-area-inset-top))] z-[100] grid h-11 w-11 place-items-center rounded-full border border-white/50 bg-white/90 text-brand-700 shadow-lg backdrop-blur-md dark:border-white/10 dark:bg-slate-800/90 dark:text-brand-400 lg:hidden"
        >
          <Menu size={22} aria-hidden="true" />
        </motion.button>
      )}

      <div className="fixed right-3 top-[max(0.75rem,env(safe-area-inset-top))] z-[100] flex items-center gap-1.5 sm:right-4 sm:gap-2 lg:top-4">
        <div className="relative">
          <motion.button
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            onClick={() => setShowLanguageMenu(!showLanguageMenu)}
            aria-haspopup="menu"
            aria-expanded={showLanguageMenu}
            className="flex h-10 items-center gap-1.5 rounded-full border border-white/50 bg-white/90 px-3 text-sm font-medium text-slate-700 shadow-lg backdrop-blur-md transition-all hover:shadow-xl dark:border-white/10 dark:bg-slate-800/90 dark:text-slate-200 sm:gap-2 sm:px-4"
          >
            <Languages size={16} className="text-brand-600 dark:text-brand-400" />
            <span>{language === 'km' ? 'ភាសាខ្មែរ' : 'English'}</span>
          </motion.button>

          <AnimatePresence>
            {showLanguageMenu && (
              <motion.div
                initial={{ opacity: 0, y: 10, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 10, scale: 0.95 }}
                role="menu"
                className="absolute top-full mt-2 right-0 w-40 max-w-[calc(100vw-1.5rem)] bg-white border border-slate-100 rounded-2xl shadow-2xl overflow-hidden py-1 dark:bg-slate-800 dark:border-slate-700"
              >
                <button
                  onClick={() => {
                    setLanguage('en');
                    setShowLanguageMenu(false);
                  }}
                  className={`w-full px-4 py-2.5 text-left text-sm flex items-center justify-between hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors ${language === 'en' ? 'text-brand-700 font-bold bg-brand-50/50 dark:text-brand-400 dark:bg-slate-700/50' : 'text-slate-600 dark:text-slate-300'}`}
                >
                  <span>English</span>
                  {language === 'en' && <Check size={14} />}
                </button>
                <button
                  onClick={() => {
                    setLanguage('km');
                    setShowLanguageMenu(false);
                  }}
                  className={`w-full px-4 py-2.5 text-left text-sm flex items-center justify-between hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors ${language === 'km' ? 'text-brand-700 font-bold bg-brand-50/50 dark:text-brand-400 dark:bg-slate-700/50' : 'text-slate-600 dark:text-slate-300'}`}
                >
                  <span>ភាសាខ្មែរ</span>
                  {language === 'km' && <Check size={14} />}
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {effectivelyAuthenticated && !isPublicHome && (
          <motion.button
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            onClick={() => setShowBusinessProfile(true)}
            title={t('businessProfileTitle')}
            className="p-2 bg-white/80 backdrop-blur-md border border-white/50 rounded-full shadow-lg text-slate-400 hover:text-slate-600 transition-colors dark:bg-slate-800/80 dark:border-white/10 dark:text-slate-500 dark:hover:text-slate-300"
          >
            <Settings size={20} />
          </motion.button>
        )}
      </div>

      <AnimatePresence>
        {showBusinessProfile && <BusinessProfile key={accountKey} onClose={() => setShowBusinessProfile(false)} />}
      </AnimatePresence>

      {authLoading && !isDemoMode ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="flex flex-col items-center gap-4">
            <div className="w-12 h-12 border-4 border-brand-200 border-t-brand-600 rounded-full animate-spin" />
            <p className="text-slate-500 dark:text-slate-400 font-medium">{t('processing')}</p>
          </div>
        </div>
      ) : isPublicHome || !effectivelyAuthenticated ? (
        <Auth isSignedIn={effectivelyAuthenticated} />
      ) : (
        <div key={accountKey} className="app-workspace flex flex-1 relative">
          <AnimatePresence>
            {isMobileNavOpen && (
              <motion.button
                type="button"
                aria-label="Close navigation"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setIsMobileNavOpen(false)}
                className="fixed inset-0 z-[110] bg-slate-950/55 backdrop-blur-[2px] lg:hidden"
              />
            )}
          </AnimatePresence>
          <Sidebar
            activeTab={activeTab}
            setActiveTab={setActiveTab}
            onLogout={logout}
            onOpenBusinessProfile={() => setShowBusinessProfile(true)}
            isOpen={isMobileNavOpen}
            onClose={() => setIsMobileNavOpen(false)}
          />

          <main className="min-w-0 flex-1 px-4 pb-8 pt-20 sm:px-6 lg:ml-72 lg:px-8 lg:pb-10 lg:pt-8">
            <div className="max-w-7xl mx-auto">
              {activeTab !== 'usage-dashboard' && <div className="relative mb-5 overflow-hidden rounded-[1.75rem] border border-[#ffb353]/30 bg-[#17162e] p-6 text-white shadow-[0_24px_55px_-32px_rgba(25,18,57,0.85)] sm:p-8">
                <div className="pointer-events-none absolute inset-0 bg-[url('/auth-keyboard-poster.webp')] bg-cover bg-[center_35%] opacity-40" aria-hidden="true" />
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#15132d] via-[#15132d]/95 to-[#15132d]/35" aria-hidden="true" />
                <div className="relative max-w-xl">
                  <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.2em] text-orange-200">Aime · Angkorgate</p>
                  <h1 className="text-2xl font-bold leading-tight text-white sm:text-3xl">{language === 'km' ? 'កន្លែងច្នៃប្រឌិតរបស់អ្នក' : 'Your creative workspace'}</h1>
                  <p className="mt-2 text-sm leading-6 text-white/80">{language === 'km' ? 'បង្កើត និងគ្រប់គ្រងមាតិកាសម្រាប់អាជីវកម្មរបស់អ្នកនៅកន្លែងតែមួយ។' : 'Create and manage content for your business in one place.'}</p>
                </div>
              </div>}
              {activeTab !== 'usage-dashboard' && <div className="mb-5 flex items-center gap-3 rounded-2xl border border-brand-100 bg-white/80 px-4 py-3 text-sm shadow-sm dark:border-slate-700 dark:bg-slate-800/80">
                <img src={activeBusiness?.logoDataUrl || '/favicon.svg'} alt="" className="h-9 w-9 rounded-lg object-cover" />
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">{language === 'km' ? 'ប្រវត្តិរូបអាជីវកម្មកំពុងប្រើ' : 'Active business profile'}</p>
                  <p className="truncate font-semibold text-brand-700 dark:text-brand-300">{activeBusiness?.businessName || (language === 'km' ? 'មិនទាន់កំណត់ឈ្មោះអាជីវកម្ម' : 'No business name saved')}</p>
                </div>
                <button type="button" onClick={() => setShowBusinessProfile(true)} className="rounded-xl px-3 py-2 font-semibold text-brand-700 hover:bg-brand-50 dark:text-brand-300 dark:hover:bg-slate-700">{language === 'km' ? 'កែប្រែ' : 'Edit'}</button>
              </div>}
              <Suspense fallback={<div className="min-h-64 animate-pulse rounded-xl bg-white/60 dark:bg-slate-800/60" aria-label="Loading section" />}>
                <div key={activeTab}>
                  {/* key={activeTab} resets the boundary on every tab switch, so a crash in
                      one tab doesn't permanently disable navigating to a different one. */}
                  <ErrorBoundary key={activeTab}>
                    {renderContent()}
                  </ErrorBoundary>
                </div>
              </Suspense>

              {/* PosterGen and VideoVoice stay mounted permanently instead of going through
                  the animated/keyed switch above (which unmounts + remounts on every tab
                  change) — both can have a generation job running in the background for
                  minutes after the AI Agent auto-navigates here, and unmounting mid-generation
                  (e.g. the user checks another tab while it's still running) silently loses
                  the result forever with no error, since it finishes inside an already-dead
                  component instance. CSS visibility keeps their state alive across tab
                  switches instead. Each gets its own Suspense boundary (rather than sharing
                  the one above) so one of them suspending on its lazy-load chunk can't hide
                  the other's already-mounted, possibly still-generating instance. */}
              {openedCreativeTabs.has('poster-gen') && <div className={activeTab === 'poster-gen' ? '' : 'hidden'}>
                <Suspense fallback={<div className="min-h-64 animate-pulse rounded-xl bg-white/60 dark:bg-slate-800/60" aria-label="Loading section" />}>
                  <PosterGen
                    automationRequest={creativeAutomation?.owner === accountKey && creativeAutomation.request.kind === 'image' ? creativeAutomation.request : null}
                    onAutomationConsumed={consumeCreativeAutomation}
                    onScheduleHandoff={handleScheduleHandoff}
                  />
                </Suspense>
              </div>}
              {openedCreativeTabs.has('video-voice') && <div className={activeTab === 'video-voice' ? '' : 'hidden'}>
                <Suspense fallback={<div className="min-h-64 animate-pulse rounded-xl bg-white/60 dark:bg-slate-800/60" aria-label="Loading section" />}>
                  <VideoVoice
                    automationRequest={creativeAutomation?.owner === accountKey && creativeAutomation.request.kind === 'video' ? creativeAutomation.request : null}
                    onAutomationConsumed={consumeCreativeAutomation}
                    onScheduleHandoff={handleScheduleHandoff}
                  />
                </Suspense>
              </div>}
              {openedCreativeTabs.has('song') && <div className={activeTab === 'song' ? '' : 'hidden'}>
                <Suspense fallback={<div className="min-h-64 animate-pulse rounded-xl bg-white/60 dark:bg-slate-800/60" aria-label="Loading song creator" />}>
                  <SongCreator />
                </Suspense>
              </div>}
              {hasOpenedScheduler && <div className={activeTab === 'scheduler' ? '' : 'hidden'}>
                <Suspense fallback={<div className="min-h-64 animate-pulse rounded-xl bg-white/60 dark:bg-slate-800/60" aria-label="Loading scheduler" />}>
                  <SchedulerHub
                    handoffRequest={scheduleHandoff?.owner === accountKey ? scheduleHandoff.request : null}
                    onHandoffConsumed={consumeScheduleHandoff}
                  />
                </Suspense>
              </div>}
            </div>
          </main>
        </div>
      )}
    </div>
  );
}
