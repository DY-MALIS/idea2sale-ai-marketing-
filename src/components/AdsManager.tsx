import React, { useEffect, useRef, useState } from 'react';
import {
  TrendingUp,
  Target,
  Plus,
  Zap,
  BarChart,
  Eye,
  Loader2,
  Sparkles,
  ArrowRight,
  CheckCircle2,
  Copy,
  ImagePlus,
  X
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useLanguage } from '../contexts/LanguageContext';
import { cn } from '../lib/utils';
import { useAuth } from '../contexts/AuthContext';
import { getLatestBusinessBranding } from '../lib/businessBranding';

const AdsManager: React.FC = () => {
  const { t, language } = useLanguage();
  const { user, isDemoMode } = useAuth();
  const cacheKey = (name: string) => `${name}_${user?.uid || 'demo'}`;
  const [targetQuery, setTargetQuery] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [strategy, setStrategy] = useState<string | null>(null);
  const [strategyError, setStrategyError] = useState<string | null>(null);
  const [isCreatingAd, setIsCreatingAd] = useState(false);
  const [adCreative, setAdCreative] = useState<string | null>(null);
  const [adError, setAdError] = useState<string | null>(null);

  const [scalingAdvice, setScalingAdvice] = useState<string | null>(null);
  const [scalingError, setScalingError] = useState<string | null>(null);
  const [isGettingScalingAdvice, setIsGettingScalingAdvice] = useState(false);

  const [productImageBase64, setProductImageBase64] = useState<string | null>(null);
  const [productImageMimeType, setProductImageMimeType] = useState<string | null>(null);
  const [productMediaSource, setProductMediaSource] = useState<'image' | 'video' | null>(null);
  const [isAnalyzingImage, setIsAnalyzingImage] = useState(false);
  const [imageAnalysis, setImageAnalysis] = useState<string | null>(null);
  const [imageAnalysisError, setImageAnalysisError] = useState<string | null>(null);
  const [scanLanguage, setScanLanguage] = useState<'km' | 'en'>(language);
  const scanLanguageRef = useRef<'km' | 'en'>(language);
  // Guards against a stale analysis response (from an earlier image/video, or an
  // earlier scan-language selection) landing after a newer one and overwriting
  // imageAnalysis/targetQuery with data tied to the wrong upload.
  const analysisRequestIdRef = useRef(0);
  const accountRequestIdRef = useRef(0);

  useEffect(() => {
    analysisRequestIdRef.current += 1;
    accountRequestIdRef.current += 1;
    setStrategy(localStorage.getItem(cacheKey('ads_strategy')));
    setAdCreative(localStorage.getItem(cacheKey('ads_creative')));
    setScalingAdvice(localStorage.getItem(cacheKey('ads_scaling_advice')));
    setImageAnalysis(null);
    setProductImageBase64(null);
    setTargetQuery('');
  }, [user?.uid, isDemoMode]);

  useEffect(() => {
    const clearOldProfileResults = () => {
      accountRequestIdRef.current += 1;
      analysisRequestIdRef.current += 1;
      setStrategy(null);
      setAdCreative(null);
      setScalingAdvice(null);
      setImageAnalysis(null);
      setIsGenerating(false);
      setIsCreatingAd(false);
      setIsGettingScalingAdvice(false);
    };
    window.addEventListener('business-profile-updated', clearOldProfileResults);
    return () => window.removeEventListener('business-profile-updated', clearOldProfileResults);
  }, []);

  const handleGetScalingAdvice = async () => {
    if (!strategy) return;
    const requestId = accountRequestIdRef.current;
    const storageKey = cacheKey('ads_scaling_advice');
    setIsGettingScalingAdvice(true);
    setScalingError(null);
    setScalingAdvice(null);
    localStorage.removeItem(storageKey);
    try {
      const businessContext = await getLatestBusinessBranding(user, isDemoMode);
      const response = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'adsScalingAdvice',
          businessContext,
          query: targetQuery,
          strategy,
        }),
      });
      const data = await response.json();
      if (requestId !== accountRequestIdRef.current) return;
      if (!response.ok) throw new Error(data.error || 'Failed to generate scaling guidance.');
      const text = data.text || 'No guidance generated.';
      setScalingAdvice(text);
      localStorage.setItem(storageKey, text);
    } catch (error: any) {
      if (requestId !== accountRequestIdRef.current) return;
      setScalingError(error.message || (language === 'km' ? 'មិនអាចបង្កើតការណែនាំបង្កើនថវិកាបានទេ។' : 'Could not generate scaling advice.'));
    } finally {
      if (requestId === accountRequestIdRef.current) setIsGettingScalingAdvice(false);
    }
  };

  const extractVideoFrame = (file: File): Promise<{ base64: string; mimeType: string }> => {
    return new Promise((resolve, reject) => {
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;
      const url = URL.createObjectURL(file);
      video.src = url;

      // A video with an unsupported/stalling codec can leave onloadedmetadata and
      // onseeked both never firing -- without this, the promise never settles,
      // isAnalyzingImage stays true forever, and the spinner/file input are stuck
      // until a page reload.
      const timeoutId = window.setTimeout(() => {
        settle(() => reject(new Error('This video took too long to read. Please try a different file.')));
      }, 15000);

      let settled = false;
      const settle = (run: () => void) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        URL.revokeObjectURL(url);
        run();
      };

      video.onloadedmetadata = () => {
        video.currentTime = Math.min(1, (video.duration || 1) / 2);
      };
      video.onseeked = () => {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx || !canvas.width || !canvas.height) {
          settle(() => reject(new Error('Could not read a frame from this video.')));
          return;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
        settle(() => resolve({ base64: dataUrl.split(',')[1], mimeType: 'image/jpeg' }));
      };
      video.onerror = () => {
        settle(() => reject(new Error('Could not read this video file.')));
      };
    });
  };

  const handleAnalyzeImage = async (base64: string, mimeType: string, sourceType: 'image' | 'video', lang: 'km' | 'en') => {
    const requestId = ++analysisRequestIdRef.current;
    setIsAnalyzingImage(true);
    setImageAnalysis(null);
    setImageAnalysisError(null);
    try {
      const businessContext = await getLatestBusinessBranding(user, isDemoMode);
      const response = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'productImageAnalyze', imageBase64: base64, imageMimeType: mimeType, sourceType, language: lang, businessContext }),
      });
      const data = await response.json();
      if (requestId !== analysisRequestIdRef.current) return;
      if (!response.ok) throw new Error(data.error || 'Failed to analyze media.');
      setImageAnalysis(data.analysis || null);
      if (data.productSummary) setTargetQuery(data.productSummary);
    } catch (error: any) {
      if (requestId !== analysisRequestIdRef.current) return;
      setImageAnalysisError(error.message || 'Error analyzing media.');
    } finally {
      if (requestId === analysisRequestIdRef.current) setIsAnalyzingImage(false);
    }
  };

  useEffect(() => {
    if (scanLanguageRef.current === language) return;
    scanLanguageRef.current = language;
    setScanLanguage(language);
    if (productImageBase64 && productImageMimeType) {
      void handleAnalyzeImage(productImageBase64, productImageMimeType, productMediaSource || 'image', language);
    }
  }, [language]);

  const handleProductImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.type.startsWith('video/')) {
      setIsAnalyzingImage(true);
      setImageAnalysis(null);
      setImageAnalysisError(null);
      extractVideoFrame(file)
        .then(({ base64, mimeType }) => {
          setProductImageBase64(base64);
          setProductImageMimeType(mimeType);
          setProductMediaSource('video');
          handleAnalyzeImage(base64, mimeType, 'video', scanLanguageRef.current);
        })
        .catch((error: any) => {
          setIsAnalyzingImage(false);
          setImageAnalysisError(error.message || 'Could not read this video file.');
        });
      return;
    }

    const reader = new FileReader();
    reader.onloadend = () => {
      const base64 = (reader.result as string).split(',')[1];
      setProductImageBase64(base64);
      setProductImageMimeType(file.type);
      setProductMediaSource('image');
      handleAnalyzeImage(base64, file.type, 'image', scanLanguageRef.current);
    };
    reader.readAsDataURL(file);
  };

  const handleRemoveProductImage = () => {
    analysisRequestIdRef.current += 1;
    setIsAnalyzingImage(false);
    setProductImageBase64(null);
    setProductImageMimeType(null);
    setProductMediaSource(null);
    setImageAnalysis(null);
    setImageAnalysisError(null);
  };

  const handleGenerateStrategy = async () => {
    if (!targetQuery.trim()) return;
    const requestId = accountRequestIdRef.current;
    const strategyKey = cacheKey('ads_strategy');
    const scalingKey = cacheKey('ads_scaling_advice');
    const creativeKey = cacheKey('ads_creative');
    setIsGenerating(true);
    setStrategy(null);
    setStrategyError(null);
    setScalingAdvice(null);
    setScalingError(null);
    localStorage.removeItem(strategyKey);
    localStorage.removeItem(scalingKey);
    try {
      const businessContext = await getLatestBusinessBranding(user, isDemoMode);
      // Khmer-detection-in-query and the Khmer-output decision now live
      // server-side (api/ai.js's adsStrategy handler) so they actually run --
      // this used to build an equivalent prompt with the same instructions but
      // never sent it, silently discarding the language-detection logic.
      const response = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'adsStrategy', query: targetQuery, language, businessContext }),
      });
      const data = await response.json();
      if (requestId !== accountRequestIdRef.current) return;
      if (!response.ok) throw new Error(data.error || 'Failed to generate strategy.');
      const text = data.strategy || 'No strategy generated.';
      setStrategy(text);
      setAdCreative(null);
      setAdError(null);
      localStorage.setItem(strategyKey, text);
      localStorage.removeItem(creativeKey);
    } catch (error: any) {
      if (requestId !== accountRequestIdRef.current) return;
      console.error(error);
      setStrategyError(error.message || (language === 'km' ? 'មិនអាចបង្កើតយុទ្ធសាស្ត្របានទេ។' : 'Could not generate a strategy.'));
    } finally {
      if (requestId === accountRequestIdRef.current) setIsGenerating(false);
    }
  };

  const handleCreateAd = async () => {
    if (!strategy) return;
    const requestId = accountRequestIdRef.current;
    const storageKey = cacheKey('ads_creative');
    setIsCreatingAd(true);
    setAdError(null);
    setAdCreative(null);
    localStorage.removeItem(storageKey);
    try {
      const businessContext = await getLatestBusinessBranding(user, isDemoMode);
      const response = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'adsCreative',
          businessContext,
          query: targetQuery,
          strategy,
        }),
      });
      const data = await response.json();
      if (requestId !== accountRequestIdRef.current) return;
      if (!response.ok) throw new Error(data.error || 'Failed to create ad.');
      const text = data.text || 'No ad generated.';
      setAdCreative(text);
      localStorage.setItem(storageKey, text);
    } catch (error: any) {
      if (requestId !== accountRequestIdRef.current) return;
      setAdError(error.message || (language === 'km' ? 'មិនអាចបង្កើតការផ្សាយពាណិជ្ជកម្មបានទេ។' : 'Could not create the ad.'));
    } finally {
      if (requestId === accountRequestIdRef.current) setIsCreatingAd(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-10 pb-20">
      <header className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
        <div>
          <h2 className="text-4xl font-display font-bold text-brand-700 dark:text-brand-400 tracking-tight flex items-center gap-3">
            {t('adsManagerLite')}
            <TrendingUp className="text-brand-500" size={32} />
          </h2>
          <p className="text-slate-500 dark:text-slate-400 mt-1 text-lg">{t('adsManagerSubtitle')}</p>
        </div>
      </header>

      <div className="rounded-2xl border border-sky-200 bg-sky-50 px-5 py-4 text-sm text-sky-800 dark:border-sky-800/60 dark:bg-sky-900/25 dark:text-sky-200">
        <strong>{language === 'km' ? 'AI Planning Workspace៖' : 'AI planning workspace:'}</strong>{' '}
        {language === 'km'
          ? 'ផ្នែកនេះបង្កើត strategy, creative និង scaling guidance។ វាមិនទាន់ភ្ជាប់ទៅ Meta Ads ឬ TikTok Ads ដើម្បីប្ដូរ budget ឬបើក campaign ដោយស្វ័យប្រវត្តិទេ។'
          : 'This area creates strategy, creative, and scaling guidance. It is not connected to Meta Ads or TikTok Ads and cannot change budgets or launch campaigns automatically.'}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-4 space-y-8">
          <div className="glass p-10 rounded-[2.5rem] shadow-sm space-y-8">
            <div>
              <h3 className="text-xl font-bold text-brand-700 dark:text-brand-400 mb-2 flex items-center gap-2">
                <Target size={20} className="text-brand-500" />
                {t('targetAnalysis')}
              </h3>
              <p className="text-sm text-slate-500 dark:text-slate-400">{t('defineSellingLabel')}</p>
            </div>

            <div className="space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-bold text-brand-400 uppercase tracking-widest text-[9px]">{t('scanLanguageLabel')}</label>
                  <div className="flex bg-brand-50 dark:bg-slate-800 p-1 rounded-xl border border-brand-100 dark:border-slate-700">
                    {(['km', 'en'] as const).map((lang) => (
                      <button
                        key={lang}
                        type="button"
                        onClick={() => {
                          scanLanguageRef.current = lang;
                          setScanLanguage(lang);
                          if (productImageBase64 && productImageMimeType) {
                            handleAnalyzeImage(productImageBase64, productImageMimeType, productMediaSource || 'image', lang);
                          }
                        }}
                        className={cn(
                          "px-3 py-1 rounded-lg text-[10px] font-black transition-all disabled:opacity-50 disabled:cursor-not-allowed",
                          scanLanguage === lang ? "bg-white dark:bg-slate-700 text-brand-700 dark:text-brand-400 shadow-sm" : "text-brand-400"
                        )}
                      >
                        {lang === 'km' ? 'ខ្មែរ' : 'English'}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="flex items-center justify-center gap-2 w-full py-3 px-4 border-2 border-dashed border-brand-200 dark:border-slate-600 rounded-2xl bg-brand-50 dark:bg-slate-800 hover:bg-brand-100 dark:hover:bg-slate-700 cursor-pointer transition-all text-sm font-bold text-brand-500">
                  {isAnalyzingImage ? <Loader2 className="animate-spin" size={16} /> : <ImagePlus size={16} />}
                  {isAnalyzingImage ? t('analyzingImage') : t('scanProductBtn')}
                  <input
                    type="file"
                    accept="image/*,video/*"
                    className="hidden"
                    disabled={isAnalyzingImage}
                    onChange={handleProductImageChange}
                  />
                </label>
                {productImageBase64 && (
                  <div className="flex items-center gap-3 p-2 rounded-2xl bg-brand-50 dark:bg-slate-800 border border-brand-100 dark:border-slate-700">
                    <img
                      src={`data:${productImageMimeType};base64,${productImageBase64}`}
                      className="w-10 h-10 rounded-xl object-cover"
                      alt="Product"
                    />
                    <span className="text-xs text-slate-500 dark:text-slate-400 flex-1 truncate">
                      {isAnalyzingImage
                        ? t('analyzingImage')
                        : imageAnalysis
                          ? (productMediaSource === 'video' ? t('videoFrameAnalyzed') : t('imageAnalyzed'))
                          : ''}
                    </span>
                    <button onClick={handleRemoveProductImage} className="text-brand-300 hover:text-red-500 transition-colors">
                      <X size={16} />
                    </button>
                  </div>
                )}
                {imageAnalysisError && <p className="text-xs text-red-500">{imageAnalysisError}</p>}
              </div>
              <div className="space-y-2">
                <label className="text-[10px] font-bold text-brand-400 uppercase tracking-widest text-[9px]">{t('productCategoryLabel')}</label>
                <input 
                  type="text"
                  value={targetQuery}
                  onChange={(e) => setTargetQuery(e.target.value)}
                  placeholder={t('productCategoryPlaceholder')}
                  className="w-full px-5 py-4 bg-brand-50 dark:bg-slate-800 border border-brand-100 dark:border-slate-600 dark:text-slate-100 rounded-2xl focus:ring-2 focus:ring-brand-500 outline-none transition-all font-medium"
                />
              </div>
              <button 
                onClick={handleGenerateStrategy}
                disabled={isGenerating || !targetQuery.trim()}
                className="w-full py-5 bg-brand-700 hover:bg-brand-800 disabled:bg-brand-200 text-white font-bold rounded-2xl flex items-center justify-center gap-2 shadow-xl shadow-brand-700/20 transition-all"
              >
                {isGenerating ? <Loader2 className="animate-spin" /> : <Zap size={18} />}
                {t('generateStrategyBtn')}
              </button>
              {strategyError && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{strategyError}</p>}
            </div>

          </div>

          <div className="bg-gradient-to-br from-brand-600 via-brand-700 to-brand-800 p-8 rounded-[2.5rem] text-white shadow-xl relative overflow-hidden group">
            <div className="absolute top-0 right-0 p-8 opacity-20 group-hover:scale-110 transition-transform duration-700">
               <TrendingUp size={120} />
            </div>
            <h4 className="text-xl font-bold mb-2">{t('automatedAdScaling')}</h4>
            <p className="text-brand-100/80 text-sm mb-6 leading-relaxed">{t('scalingDescription')}</p>
            <button
              onClick={handleGetScalingAdvice}
              disabled={!strategy || isGettingScalingAdvice}
              className="w-full py-4 font-bold rounded-xl transition-all shadow-lg bg-white text-brand-700 dark:text-brand-400 hover:bg-brand-50 disabled:opacity-60 flex items-center justify-center gap-2"
            >
              {isGettingScalingAdvice ? <Loader2 size={18} className="animate-spin" /> : <Zap size={18} />}
              {t('activateScalingBtn')}
            </button>
            {!strategy && (
              <p className="text-brand-100/70 text-xs mt-3">{t('scalingNeedsStrategy')}</p>
            )}
            {scalingAdvice && (
              <div className="mt-6 pt-6 border-t border-white/20 whitespace-pre-wrap text-sm leading-relaxed text-brand-50">
                {scalingAdvice}
              </div>
            )}
            {scalingError && <p role="alert" className="mt-4 text-sm text-white">{scalingError}</p>}
          </div>
        </div>

        <div className="lg:col-span-8 space-y-8">
          {(isAnalyzingImage || imageAnalysis) && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              className="glass p-8 rounded-[2.5rem] shadow-sm space-y-4"
            >
              <div className="flex items-center gap-3">
                <div className="p-3 bg-brand-50 dark:bg-slate-800 text-brand-600 dark:text-brand-400 rounded-2xl">
                  <Eye size={22} />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-brand-700 dark:text-brand-400 m-0">{t('productImageAnalysisTitle')}</h3>
                  <p className="text-sm text-slate-500 dark:text-slate-400 m-0">{t('generatedByAiStrategist')}</p>
                </div>
              </div>
              {isAnalyzingImage ? (
                <div className="flex items-center gap-3 text-brand-500">
                  <Loader2 className="animate-spin" size={18} />
                  <span className="text-sm font-medium">{t('analyzingImage')}</span>
                </div>
              ) : (
                <div className="whitespace-pre-wrap text-brand-700 dark:text-brand-400 leading-relaxed text-sm font-sans">
                  {imageAnalysis}
                </div>
              )}
            </motion.div>
          )}
          <AnimatePresence mode="wait">
            {!strategy && !isGenerating ? (
              <motion.div 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="glass p-12 rounded-[3rem] h-full flex flex-col items-center justify-center text-center space-y-6"
              >
                <div className="w-24 h-24 bg-brand-50 dark:bg-slate-800 rounded-[3rem] flex items-center justify-center border border-brand-100 dark:border-slate-700 shadow-inner">
                  <BarChart size={40} className="text-brand-200" />
                </div>
                <div>
                  <h3 className="text-2xl font-bold text-brand-700 dark:text-brand-400">{t('noActiveStrategy')}</h3>
                  <p className="text-slate-500 dark:text-slate-400 max-w-sm mx-auto mt-2">{t('enterProductDetailsDesc')}</p>
                </div>
              </motion.div>
            ) : isGenerating ? (
              <motion.div 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="glass p-12 rounded-[3rem] h-full flex flex-col items-center justify-center text-center space-y-6"
              >
                <div className="relative">
                  <div className="w-20 h-20 border-4 border-brand-100 border-t-brand-600 rounded-full animate-spin" />
                  <Sparkles className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-brand-600 animate-pulse" size={24} />
                </div>
                <div>
                  <p className="text-xl font-bold text-brand-700 dark:text-brand-400 animate-pulse">{t('analyzingMarketSegments')}</p>
                  <p className="text-brand-500">{t('findingProfitableAudience')}</p>
                </div>
              </motion.div>
            ) : (
              <motion.div 
                initial={{ opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                className="glass p-12 rounded-[3rem] shadow-sm flex flex-col gap-8"
              >
                <div className="flex justify-between items-center pb-6 border-b border-brand-100">
                  <div className="flex items-center gap-3">
                    <div className="p-3 bg-brand-50 dark:bg-slate-800 text-brand-600 dark:text-brand-400 rounded-2xl">
                      <Zap size={24} />
                    </div>
                    <div>
                      <h3 className="text-2xl font-bold text-brand-700 dark:text-brand-400 m-0">{t('recommendedAdStrategy')}</h3>
                      <p className="text-sm text-slate-500 dark:text-slate-400 m-0">{t('generatedByAiStrategist')}</p>
                    </div>
                  </div>
                  <button
                    onClick={handleCreateAd}
                    disabled={isCreatingAd}
                    className="flex items-center gap-2 px-6 py-3 bg-brand-50 dark:bg-slate-800 text-brand-600 dark:text-brand-400 rounded-2xl font-bold text-sm hover:bg-white dark:hover:bg-slate-700 border border-brand-100 dark:border-slate-700 shadow-sm transition-all group disabled:opacity-60"
                  >
                    {isCreatingAd ? (language === 'km' ? 'កំពុងបង្កើត...' : 'Creating...') : t('nextStepCreateAd')}
                    {isCreatingAd ? <Loader2 size={18} className="animate-spin" /> : <ArrowRight size={18} className="group-hover:translate-x-1 transition-transform" />}
                  </button>
                </div>
                {adError && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{adError}</p>}
                
                <div className="prose prose-brand max-w-none">
                  <div className="whitespace-pre-wrap text-brand-700 dark:text-brand-400 leading-relaxed font-sans">
                    {strategy}
                  </div>
                </div>

                {adCreative && (
                  <div className="rounded-[2rem] border border-brand-100 dark:border-slate-700 bg-brand-50/70 dark:bg-slate-800/70 p-6 space-y-4">
                    <div className="flex items-center justify-between gap-4">
                      <h4 className="text-lg font-bold text-brand-700 dark:text-brand-400 m-0 flex items-center gap-2">
                        <CheckCircle2 size={18} className="text-emerald-500" />
                        {language === 'km' ? 'Ad ដែលត្រៀមប្រើបាន' : 'Ready-to-Use Ad'}
                      </h4>
                      <button
                        onClick={() => navigator.clipboard.writeText(adCreative)}
                        className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-800 text-brand-600 rounded-xl border border-brand-100 text-sm font-bold hover:bg-brand-50 dark:hover:bg-slate-700 transition-all"
                      >
                        <Copy size={16} />
                        {language === 'km' ? 'ចម្លង' : 'Copy'}
                      </button>
                    </div>
                    <div className="whitespace-pre-wrap text-brand-700 dark:text-brand-400 leading-relaxed">
                      {adCreative}
                    </div>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
};

export default AdsManager;
