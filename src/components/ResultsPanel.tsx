import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { WeibullResult, Language, GroupDataset, AIProvider, GeminiModel, AgnesModel, OpenAIModel, ClaudeModel, AIModelOption } from '../types';
import { analyzeWithAI, fetchProviderModels, DEFAULT_GEMINI_MODELS, DEFAULT_AGNES_MODELS } from '../services/aiService';
import TheoreticalGuide from './TheoreticalGuide';
import { t } from '../utils/locales';
import {
    SparklesIcon,
    BeakerIcon,
    ExclamationTriangleIcon,
    InformationCircleIcon,
    TableCellsIcon,
    ChartBarIcon,
    BookOpenIcon,
    KeyIcon,
    XMarkIcon,
    ChevronDownIcon,
    ArrowPathIcon
} from '@heroicons/react/24/outline';
import { StarIcon } from '@heroicons/react/24/solid';

interface ResultsPanelProps {
    groups?: GroupDataset[];
    result1?: WeibullResult | null;
    result2?: WeibullResult | null;
    isDualMode?: boolean;
    isMultiMode?: boolean;
    label1?: string;
    label2?: string;
    onTogglePoint?: (groupIndex: number, pointId: number, currentStatus: 'F' | 'S') => void;
    lang: Language;
    onAiAnalysisChange?: (text: string | null) => void;
}

const MetricCard = ({
    label,
    value,
    subtext,
    colorClass,
    warning = false,
    tooltip
}: {
    label: string,
    value: string,
    subtext?: string,
    colorClass: string,
    warning?: boolean,
    tooltip?: string
}) => (
    <div className={`relative group p-4 rounded-2xl flex flex-col transition-all duration-200 ${warning ? '' : 'soft-inset'}`}
        style={warning
            ? { backgroundColor: 'color-mix(in srgb, #F59E0B 10%, var(--brand-bg))', boxShadow: 'var(--shadow-inset-sm)' }
            : {}}
    >
        <div className="flex justify-between items-start">
            <span className="fs-micro font-bold uppercase tracking-wider mb-1 flex items-center gap-1" style={{ color: 'var(--text-secondary)' }}>
                {label}
                {warning && <ExclamationTriangleIcon className="w-3.5 h-3.5 text-amber-500" />}
            </span>
            {tooltip && (
                <div className="relative ml-1">
                    <InformationCircleIcon className="w-4 h-4 cursor-help" style={{ color: 'var(--text-secondary)' }} />
                    <div className="absolute bottom-full right-0 mb-2 w-48 text-white fs-small p-2 rounded-lg shadow-lg opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-10 hidden group-hover:block" style={{ backgroundColor: 'var(--text-primary)' }}>
                        {tooltip}
                        <div className="absolute top-full right-1 -translate-x-1/2 border-4 border-transparent" style={{ borderTopColor: 'var(--text-primary)' }}></div>
                    </div>
                </div>
            )}
        </div>
        <div className={`fs-title font-black tracking-tight ${colorClass}`} style={{ color: warning ? undefined : 'var(--text-primary)' }}>{value}</div>
        {subtext && <div className={`fs-small mt-1 font-medium ${warning ? 'text-amber-600' : ''}`} style={{ color: warning ? undefined : 'var(--text-secondary)' }}>{subtext}</div>}
    </div>
);

type TabType = 'INSIGHTS' | 'DATA' | 'THEORY';
type DynamicModelProvider = 'GEMINI' | 'AGNES';

interface CachedModelCatalog {
    models: AIModelOption[];
    syncedAt: number;
}

const MODEL_CACHE_KEY: Record<DynamicModelProvider, string> = {
    GEMINI: 'gemini_models_cache',
    AGNES: 'agnes_models_cache',
};

const loadCachedCatalog = (provider: DynamicModelProvider): CachedModelCatalog | null => {
    try {
        const raw = localStorage.getItem(MODEL_CACHE_KEY[provider]);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !Array.isArray(parsed.models)) return null;
        const valid = parsed.models.filter(
            (m: any): m is AIModelOption =>
                m && typeof m.id === 'string' && m.id.trim().length > 0 && typeof m.label === 'string'
        );
        if (valid.length === 0) return null;
        return {
            models: valid,
            syncedAt: typeof parsed.syncedAt === 'number' ? parsed.syncedAt : Date.now(),
        };
    } catch {
        return null;
    }
};

const saveCachedCatalog = (provider: DynamicModelProvider, models: AIModelOption[]): number => {
    const syncedAt = Date.now();
    try {
        localStorage.setItem(MODEL_CACHE_KEY[provider], JSON.stringify({ models, syncedAt }));
    } catch {
        // Ignore storage quota errors; live state still works in memory.
    }
    return syncedAt;
};

const ResultsPanel: React.FC<ResultsPanelProps> = ({
    groups,
    result1,
    result2,
    isDualMode = false,
    isMultiMode = false,
    label1 = "Group A",
    label2 = "Group B",
    onTogglePoint,
    lang,
    onAiAnalysisChange
}) => {
    const [activeTab, setActiveTab] = useState<TabType>('INSIGHTS');
    const [aiAnalysis, setAiAnalysis] = useState<string | null>(null);
    const handleSetAiAnalysis = (text: string | null) => {
        setAiAnalysis(text);
        onAiAnalysisChange?.(text);
    };

    // AI output is single-language (see aiService languageRule). When the UI
    // language changes, discard the stale analysis so in-app display and
    // exports never mix locales — the user regenerates via the analyze button.
    const prevLangRef = useRef(lang);
    useEffect(() => {
        if (prevLangRef.current !== lang) {
            prevLangRef.current = lang;
            handleSetAiAnalysis(null);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [lang]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // AI Provider & API KEY Logic
    const [showKeyModal, setShowKeyModal] = useState(false);
    const [activeProvider, setActiveProvider] = useState<AIProvider>((localStorage.getItem('ai_provider') as AIProvider) || 'GEMINI');

    // Dynamic model catalogs (Gemini & Agnes): initialized from localStorage cache
    // when available, falling back to built-in seeds until the first live sync.
    const initialGeminiCache = useMemo(() => loadCachedCatalog('GEMINI'), []);
    const initialAgnesCache = useMemo(() => loadCachedCatalog('AGNES'), []);

    const [geminiModels, setGeminiModels] = useState<AIModelOption[]>(() => initialGeminiCache?.models ?? DEFAULT_GEMINI_MODELS);
    const [agnesModels, setAgnesModels] = useState<AIModelOption[]>(() => initialAgnesCache?.models ?? DEFAULT_AGNES_MODELS);
    const [geminiModel, setGeminiModel] = useState<GeminiModel>(
        () => localStorage.getItem('gemini_model') || initialGeminiCache?.models[0]?.id || DEFAULT_GEMINI_MODELS[0].id
    );
    const [agnesModel, setAgnesModel] = useState<AgnesModel>(
        () => localStorage.getItem('agnes_model') || initialAgnesCache?.models[0]?.id || DEFAULT_AGNES_MODELS[0].id
    );
    const [openaiModel, setOpenaiModel] = useState<OpenAIModel>((localStorage.getItem('openai_model') as OpenAIModel) || 'gpt-4o-mini');
    const [claudeModel, setClaudeModel] = useState<ClaudeModel>((localStorage.getItem('claude_model') as ClaudeModel) || 'claude-sonnet-4-6');

    const [geminiKey, setGeminiKey] = useState<string | null>(localStorage.getItem('gemini_api_key'));
    const [openaiKey, setOpenaiKey] = useState<string | null>(localStorage.getItem('openai_api_key'));
    const [agnesKey, setAgnesKey] = useState<string | null>(localStorage.getItem('agnes_api_key'));
    const [claudeKey, setClaudeKey] = useState<string | null>(localStorage.getItem('claude_api_key'));
    const [apiKeyInput, setApiKeyInput] = useState<string>(() => {
        const prov = (localStorage.getItem('ai_provider') as AIProvider) || 'GEMINI';
        if (prov === 'GEMINI') return localStorage.getItem('gemini_api_key') || '';
        if (prov === 'OPENAI') return localStorage.getItem('openai_api_key') || '';
        if (prov === 'AGNES') return localStorage.getItem('agnes_api_key') || '';
        return localStorage.getItem('claude_api_key') || '';
    });

    const [modelsLoading, setModelsLoading] = useState(false);
    const [modelsSyncError, setModelsSyncError] = useState<string | null>(null);
    const [modelsSyncedAt, setModelsSyncedAt] = useState<Record<DynamicModelProvider, number | null>>({
        GEMINI: initialGeminiCache?.syncedAt ?? null,
        AGNES: initialAgnesCache?.syncedAt ?? null,
    });
    const lastSyncedKeyRef = useRef<Record<DynamicModelProvider, string | null>>({
        GEMINI: null,
        AGNES: null,
    });
    const manualSyncAbortRef = useRef<AbortController | null>(null);

    const getSavedKeyForProvider = useCallback((prov: AIProvider): string | null => {
        if (prov === 'GEMINI') return geminiKey;
        if (prov === 'OPENAI') return openaiKey;
        if (prov === 'AGNES') return agnesKey;
        return claudeKey;
    }, [geminiKey, openaiKey, agnesKey, claudeKey]);

    const openKeyModal = useCallback(() => {
        setApiKeyInput(getSavedKeyForProvider(activeProvider) || '');
        setModelsSyncError(null);
        setShowKeyModal(true);
    }, [activeProvider, getSavedKeyForProvider]);

    const handleProviderChange = (nextProvider: AIProvider) => {
        manualSyncAbortRef.current?.abort();
        setActiveProvider(nextProvider);
        setApiKeyInput(getSavedKeyForProvider(nextProvider) || '');
        setModelsSyncError(null);
        setModelsLoading(false);
    };

    const syncModelsForProvider = useCallback(async (
        provider: DynamicModelProvider,
        rawKey: string,
        signal?: AbortSignal
    ) => {
        const key = rawKey.trim();
        if (!key) return;

        setModelsLoading(true);
        setModelsSyncError(null);
        try {
            const liveModels = await fetchProviderModels(provider, key, signal);
            if (signal?.aborted) return;

            if (liveModels.length === 0) {
                setModelsSyncError(
                    lang === 'zh'
                        ? '供應商未回傳可用的文字模型，維持目前清單。'
                        : 'No compatible text models returned; keeping current list.'
                );
                return;
            }

            const syncedAt = saveCachedCatalog(provider, liveModels);
            setModelsSyncedAt(prev => ({ ...prev, [provider]: syncedAt }));
            lastSyncedKeyRef.current[provider] = key;

            if (provider === 'GEMINI') {
                setGeminiModels(liveModels);
                setGeminiModel(prev => {
                    const next = liveModels.some(m => m.id === prev) ? prev : liveModels[0].id;
                    localStorage.setItem('gemini_model', next);
                    return next;
                });
            } else {
                setAgnesModels(liveModels);
                setAgnesModel(prev => {
                    const next = liveModels.some(m => m.id === prev) ? prev : liveModels[0].id;
                    localStorage.setItem('agnes_model', next);
                    return next;
                });
            }
        } catch (err: any) {
            if (signal?.aborted || err?.name === 'AbortError') return;
            const status = err?.status ?? err?.code ?? err?.response?.status;
            const errMsg = String(err?.message ?? '');
            const isAuthError = status === 400 || status === 401 || status === 403 || /(API_KEY_INVALID|API key not valid|Unauthorized|invalid_api_key)/i.test(errMsg);
            setModelsSyncError(
                isAuthError
                    ? (lang === 'zh'
                        ? 'API Key 無效或無權限，無法載入最新模型清單。'
                        : 'Invalid or unauthorized API Key; unable to load live models.')
                    : (lang === 'zh'
                        ? '無法連線取得最新模型，目前顯示快取／預設清單。'
                        : 'Could not sync live models; showing cached/default list.')
            );
        } finally {
            if (!signal?.aborted) {
                setModelsLoading(false);
            }
        }
    }, [lang]);

    // Auto-sync live models whenever AI Settings opens for Gemini/Agnes or when
    // the user enters/changes the API key (debounced while typing).
    useEffect(() => {
        if (!showKeyModal) {
            manualSyncAbortRef.current?.abort();
            lastSyncedKeyRef.current = { GEMINI: null, AGNES: null };
            setModelsLoading(false);
            setModelsSyncError(null);
            return;
        }

        if (activeProvider !== 'GEMINI' && activeProvider !== 'AGNES') {
            setModelsLoading(false);
            setModelsSyncError(null);
            return;
        }

        const trimmedKey = apiKeyInput.trim();
        if (!trimmedKey) {
            setModelsLoading(false);
            setModelsSyncError(null);
            return;
        }

        if (lastSyncedKeyRef.current[activeProvider] === trimmedKey) {
            return;
        }

        const controller = new AbortController();
        const savedKey = getSavedKeyForProvider(activeProvider)?.trim() || '';
        const delayMs = trimmedKey === savedKey ? 0 : 600;

        const timer = window.setTimeout(() => {
            void syncModelsForProvider(activeProvider, trimmedKey, controller.signal);
        }, delayMs);

        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [showKeyModal, activeProvider, apiKeyInput, getSavedKeyForProvider, syncModelsForProvider]);

    const handleManualSyncModels = () => {
        if ((activeProvider !== 'GEMINI' && activeProvider !== 'AGNES') || !apiKeyInput.trim()) return;
        manualSyncAbortRef.current?.abort();
        const controller = new AbortController();
        manualSyncAbortRef.current = controller;
        lastSyncedKeyRef.current[activeProvider] = null;
        void syncModelsForProvider(activeProvider, apiKeyInput, controller.signal);
    };

    const effectiveGroups = useMemo(() => {
        if (groups && groups.length > 0) return groups;
        const res: GroupDataset[] = [];
        if (result1) res.push({ id: 'g1', label: label1 || (lang === 'zh' ? 'A 組' : 'Group A'), text: '', color: '#1E3A5F', result: result1, visible: true });
        if (result2) res.push({ id: 'g2', label: label2 || (lang === 'zh' ? 'B 組' : 'Group B'), text: '', color: '#e11d48', result: result2, visible: true });
        return res;
    }, [groups, result1, result2, label1, label2, lang]);

    const validGroups = useMemo(() => effectiveGroups.filter(g => g.result !== null), [effectiveGroups]);
    const isMultiple = validGroups.length > 1;

    const handleAIAnalyze = async (keyToUse?: string, providerToUse?: AIProvider) => {
        const prov = providerToUse || activeProvider;
        const key = keyToUse || getSavedKeyForProvider(prov);

        if (!key) {
            openKeyModal();
            return;
        }

        if (validGroups.length === 0) return;
        setLoading(true);
        setError(null);
        try {
            const fallbackModels = prov === 'GEMINI'
                ? geminiModels.map(m => m.id)
                : prov === 'AGNES'
                    ? agnesModels.map(m => m.id)
                    : [];
            const text = await analyzeWithAI(
                effectiveGroups,
                null,
                isMultiple,
                lang,
                key,
                prov,
                geminiModel,
                openaiModel,
                claudeModel,
                label1,
                label2,
                agnesModel,
                fallbackModels
            );
            handleSetAiAnalysis(text || "No analysis returned.");
        } catch (e: any) {
            setError(e.message || "An error occurred.");
            if (e.message?.includes("API Key") || e.message?.includes("401")) {
                openKeyModal();
            }
        } finally {
            setLoading(false);
        }
    };

    const handleSaveKey = () => {
        if (apiKeyInput.trim()) {
            const key = apiKeyInput.trim();
            if (activeProvider === 'GEMINI') {
                localStorage.setItem('gemini_api_key', key);
                localStorage.setItem('gemini_model', geminiModel);
                setGeminiKey(key);
            } else if (activeProvider === 'AGNES') {
                localStorage.setItem('agnes_api_key', key);
                localStorage.setItem('agnes_model', agnesModel);
                setAgnesKey(key);
            } else if (activeProvider === 'CLAUDE') {
                localStorage.setItem('claude_api_key', key);
                setClaudeKey(key);
            } else {
                localStorage.setItem('openai_api_key', key);
                setOpenaiKey(key);
            }
            localStorage.setItem('ai_provider', activeProvider);
            setShowKeyModal(false);
            handleAIAnalyze(key, activeProvider);
        }
    };

    const formatAIResponse = (text: string) => {
        if (!text) return '';
        let clean = text;
        clean = clean.replace(/\\\[(.*?)\\\]/g, '$1');
        clean = clean.replace(/\$\$(.*?)\$\$/g, '$1');
        clean = clean.replace(/\\\((.*?)\\\)/g, '$1');
        clean = clean.replace(/\$(.*?)\$/g, '$1');
        clean = clean.replace(/\\beta/gi, 'Beta');
        clean = clean.replace(/\\eta/gi, 'Eta');
        clean = clean.replace(/\\alpha/gi, 'Alpha');
        clean = clean.replace(/\\times/gi, '×');
        clean = clean.replace(/\\approx/gi, '≈');
        clean = clean.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
        clean = clean.replace(/\n/g, '<br/>');
        clean = clean.replace(/([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+)/g, '<span style="color:#1D4ED8;font-weight:500">$1</span>');
        return clean;
    };

    if (validGroups.length === 0) {
        return (
            <div className="h-full flex flex-col items-center justify-center p-8" style={{ color: 'var(--text-secondary)', backgroundColor: 'color-mix(in srgb, var(--bg-app) 50%, var(--bg-surface))' }}>
                <BeakerIcon className="w-16 h-16 mb-4 opacity-30" style={{ color: 'var(--text-secondary)' }} />
                <p className="fs-body font-medium">{t('results.ai.awaiting', lang)}</p>
                <p className="fs-small mt-2 text-center max-w-[200px]" style={{ color: 'var(--text-secondary)' }}>{t('results.ai.awaitingSub', lang)}</p>
            </div>
        );
    }

    const isLowR2 = validGroups.some(g => g.result && g.result.rSquared < 0.9);
    const getFailureModeLabel = (beta: number) => {
        if (beta < 0.9) return t('results.metrics.infant', lang);
        if (beta <= 1.1) return t('results.metrics.random', lang);
        return t('results.metrics.wearout', lang);
    };

    const maxRows = Math.max(...validGroups.map(g => g.result?.dataPoints.length || 0), 0);
    const dataRows = Array.from({ length: maxRows }, (_, i) => i);

    return (
        <div className="flex flex-col h-full w-full transition-colors relative" style={{ backgroundColor: 'var(--bg-app)' }}>
            {/* Tabs */}
            <div className="flex m-3 mb-0 p-1 rounded-2xl soft-inset transition-colors">
                {[
                    { id: 'INSIGHTS', label: t('results.tabs.insights', lang), icon: ChartBarIcon },
                    { id: 'DATA', label: t('results.tabs.data', lang), icon: TableCellsIcon },
                    { id: 'THEORY', label: t('results.tabs.guide', lang), icon: BookOpenIcon }
                ].map(tab => (
                    <button
                        key={tab.id}
                        onClick={() => setActiveTab(tab.id as TabType)}
                        className={`flex-1 py-2.5 fs-small font-bold uppercase tracking-wider flex items-center justify-center space-x-2 rounded-lg transition-all cursor-pointer`}
                        style={activeTab === tab.id
                            ? { color: 'var(--accent)', backgroundColor: 'var(--brand-bg)', boxShadow: 'var(--shadow-raised-sm)' }
                            : { color: 'var(--text-secondary)' }}
                    >
                        <tab.icon className="w-4 h-4" />
                        <span>{tab.label}</span>
                    </button>
                ))}
            </div>

            {/* Content Area */}
            <div className="flex-1 overflow-hidden relative">
                {activeTab === 'THEORY' && <TheoreticalGuide lang={lang} />}

                {activeTab === 'DATA' && (
                    <div className="flex flex-col h-full transition-colors" style={{ backgroundColor: 'var(--bg-surface)' }}>
                        <div className="px-4 py-3 flex justify-between items-center shrink-0" style={{ backgroundColor: 'var(--bg-app)' }}>
                            <h3 className="font-bold fs-body flex items-center">
                                <TableCellsIcon className="w-4 h-4 mr-2" style={{ color: 'var(--accent)' }} />
                                <span style={{ color: 'var(--text-primary)' }}>{t('results.table.dataPoints', lang)}</span>
                            </h3>
                            <span className="fs-micro uppercase font-bold tracking-widest px-3 py-1 rounded-lg soft-inset-sm" style={{ color: 'var(--text-secondary)' }}>
                                {isDualMode ? t('results.table.comparative', lang) : t('results.table.single', lang)}
                            </span>
                        </div>
                        <div className="overflow-auto flex-1 pb-28 lg:pb-6">
                            <table className="w-full fs-body text-left">
                                <thead className="font-bold sticky top-0 z-10" style={{ color: 'var(--text-secondary)', borderBottom: '1px solid var(--border)' }}>
                                    <tr>
                                        <th className="px-3 py-2 w-10 font-mono" style={{ backgroundColor: 'var(--bg-app)' }}>#</th>
                                        {validGroups.map((g) => (
                                            <React.Fragment key={g.id}>
                                                <th className="px-3 py-2 border-l" style={{ backgroundColor: `color-mix(in srgb, ${g.color} 8%, transparent)`, borderColor: 'var(--border)', color: g.color }}>
                                                    {g.label} <span className="font-normal ml-1" style={{ color: 'var(--text-secondary)' }}>({t('results.table.time', lang)})</span>
                                                </th>
                                                <th className="px-2 py-2 text-center w-16" style={{ backgroundColor: `color-mix(in srgb, ${g.color} 8%, transparent)`, color: g.color }}>
                                                    {t('results.table.status', lang)}
                                                </th>
                                            </React.Fragment>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody className="font-mono" style={{ color: 'var(--text-primary)' }}>
                                    {dataRows.map((rowIndex) => (
                                        <tr key={rowIndex + 1} className="transition-colors" style={{ borderBottom: '1px solid var(--border)' }}>
                                            <td className="px-3 py-1.5" style={{ color: 'var(--text-secondary)' }}>{rowIndex + 1}</td>
                                            {validGroups.map((g) => {
                                                const pt = g.result?.dataPoints[rowIndex];
                                                const groupIndexInAll = effectiveGroups.findIndex(eg => eg.id === g.id) + 1;
                                                return (
                                                    <React.Fragment key={g.id}>
                                                        <td className="px-3 py-1.5 border-l" style={{ borderColor: 'var(--border)' }}>
                                                            {pt ? pt.time.toFixed(2) : '-'}
                                                        </td>
                                                        <td className="px-3 py-2 text-center">
                                                            {pt ? (
                                                                <button
                                                                    onClick={() => onTogglePoint && onTogglePoint(groupIndexInAll, pt.id, pt.status)}
                                                                    className={`px-2 py-1 w-full inline-flex items-center justify-center rounded fs-micro font-bold uppercase tracking-tighter cursor-pointer transition-all`}
                                                                    style={{
                                                                        backgroundColor: pt.status === 'F' ? `color-mix(in srgb, ${g.color} 12%, var(--brand-bg))` : 'color-mix(in srgb, #F59E0B 12%, var(--brand-bg))',
                                                                        color: pt.status === 'F' ? g.color : '#D97706',
                                                                        boxShadow: 'var(--shadow-inset-sm)'
                                                                    }}
                                                                >
                                                                    {pt.status === 'F' ? t('results.table.fail', lang) : t('results.table.susp', lang)}
                                                                </button>
                                                            ) : '-'}
                                                        </td>
                                                    </React.Fragment>
                                                );
                                            })}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}

                {activeTab === 'INSIGHTS' && (
                    <div className="h-full overflow-y-auto p-4 space-y-6 pb-28 lg:pb-6">
                        {!isMultiple && validGroups[0]?.result ? (
                            <div className="space-y-3">
                                <MetricCard label={t('results.metrics.shape', lang)} value={validGroups[0].result.beta.toFixed(3)} subtext={getFailureModeLabel(validGroups[0].result.beta)} colorClass="text-[var(--accent-interactive)]" />
                                <MetricCard label={t('results.metrics.scale', lang)} value={validGroups[0].result.eta.toFixed(2)} subtext={t('results.metrics.charLife', lang)} colorClass="text-emerald-600" />
                                <MetricCard label={t('results.metrics.mttf', lang)} value={validGroups[0].result.mttf.toFixed(2)} subtext={t('results.metrics.mttfSub', lang)} colorClass="text-[var(--accent-interactive)]" />
                                <MetricCard label={t('results.metrics.r2', lang)} value={validGroups[0].result.rSquared.toFixed(4)} subtext={validGroups[0].result.rSquared < 0.9 ? t('results.metrics.poorFit', lang) : t('results.metrics.excellentFit', lang)} colorClass={validGroups[0].result.rSquared < 0.9 ? "text-amber-600" : "text-purple-600"} warning={validGroups[0].result.rSquared < 0.9} tooltip={t('results.metrics.r2Tooltip', lang)} />
                            </div>
                        ) : (
                            <div className="rounded-3xl soft-raised overflow-x-auto">
                                <table className="w-full fs-body text-left">
                                    <thead className="font-bold" style={{ color: 'var(--text-secondary)', borderBottom: '1px solid var(--border)', backgroundColor: 'var(--bg-app)' }}>
                                        <tr>
                                            <th className="px-4 py-3">Metric</th>
                                            {validGroups.map(g => (
                                                <th key={g.id} className="px-4 py-3" style={{ color: g.color }}>{g.label}</th>
                                            ))}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {[
                                            { l: 'Beta (β)', getV: (r: WeibullResult) => r.beta.toFixed(3) },
                                            { l: 'Eta (η)', getV: (r: WeibullResult) => r.eta.toFixed(1) },
                                            { l: 'MTTF', getV: (r: WeibullResult) => r.mttf.toFixed(1) },
                                            { l: 'R²', getV: (r: WeibullResult) => r.rSquared.toFixed(4) }
                                        ].map((row, idx) => (
                                            <tr key={idx} className="transition-colors" style={{ borderBottom: '1px solid var(--border)' }}>
                                                <td className="px-4 py-4 font-semibold" style={{ color: 'var(--text-secondary)' }}>{row.l}</td>
                                                {validGroups.map(g => (
                                                    <td key={g.id} className="px-4 py-4 font-mono font-bold fs-title" style={{ color: 'var(--text-primary)' }}>
                                                        {g.result ? row.getV(g.result) : '-'}
                                                    </td>
                                                ))}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}

                        <div className="rounded-3xl p-5 soft-raised">
                            <div className="flex justify-between items-center mb-4 gap-2">
                                <h3 className="fs-body font-bold flex items-center tracking-widest uppercase" style={{ color: 'var(--accent)' }}>
                                    <SparklesIcon className="w-4 h-4 mr-2 shrink-0" style={{ color: 'var(--accent)' }} />
                                    {t('results.ai.title', lang)}
                                </h3>
                                {(geminiKey || openaiKey || agnesKey || claudeKey) && (
                                    <button
                                        onClick={openKeyModal}
                                        className="fs-micro flex items-center gap-1 font-bold uppercase tracking-tighter transition-colors cursor-pointer shrink-0"
                                        style={{ color: 'var(--accent)' }}
                                        title={lang === 'zh' ? '變更 API Key 與模型設定' : 'Change API Key & Model'}
                                    >
                                        <KeyIcon className="w-3 h-3" />
                                        Settings
                                    </button>
                                )}
                            </div>
                            {getSavedKeyForProvider(activeProvider) && (
                                <button
                                    type="button"
                                    onClick={openKeyModal}
                                    className="w-full mb-3 px-3 py-1.5 rounded-lg soft-inset-sm flex items-center justify-between gap-2 text-left transition-opacity hover:opacity-85 cursor-pointer"
                                    title={lang === 'zh' ? '點擊切換供應商或模型' : 'Click to change provider or model'}
                                >
                                    <span className="fs-micro font-bold uppercase tracking-wider shrink-0" style={{ color: 'var(--text-secondary)' }}>
                                        {activeProvider}
                                    </span>
                                    <span className="fs-micro font-mono font-semibold truncate" style={{ color: 'var(--accent)' }}>
                                        {activeProvider === 'GEMINI'
                                            ? geminiModel
                                            : activeProvider === 'AGNES'
                                                ? agnesModel
                                                : activeProvider === 'OPENAI'
                                                    ? openaiModel
                                                    : claudeModel}
                                    </span>
                                </button>
                            )}
                            {error && <div className="p-3 fs-small rounded-lg mb-2" style={{ backgroundColor: 'color-mix(in srgb, var(--error) 10%, var(--brand-bg))', color: 'var(--error)', boxShadow: 'var(--shadow-inset-sm)' }}>{error}</div>}
                            {!aiAnalysis ? (
                                <div className="text-center py-4">
                                    <p className="fs-small mb-4 font-medium italic" style={{ color: 'color-mix(in srgb, var(--accent) 40%, var(--text-secondary))' }}>{t('results.ai.prompt', lang)}</p>
                                    <button
                                        onClick={() => handleAIAnalyze()}
                                        disabled={loading || validGroups.length === 0}
                                        className={`w-full py-3 rounded-xl fs-body font-bold uppercase tracking-widest text-white soft-accent-btn flex items-center justify-center space-x-2 ${loading ? 'cursor-wait opacity-60' : ''}`}
                                    >
                                        {loading ? <><div className="w-3 h-3 border-2 border-white/30 border-t-white rounded-full animate-spin mr-2"></div>{t('results.ai.analyzing', lang)}</> : <><StarIcon className="w-4 h-4 mr-1" /><span>{t('results.ai.generate', lang)}</span></>}
                                    </button>
                                </div>
                            ) : (
                                <div className="animate-scaleIn">
                                    <div className="p-4 rounded-xl soft-inset fs-body leading-relaxed" style={{ color: 'var(--text-primary)' }}>
                                        <div dangerouslySetInnerHTML={{ __html: formatAIResponse(aiAnalysis) }} />
                                    </div>
                                    <button onClick={() => handleSetAiAnalysis(null)} className="mt-4 fs-micro font-bold uppercase tracking-widest block w-full text-center transition-colors animate-fadeIn" style={{ color: 'var(--text-secondary)' }}>
                                        {t('results.ai.reset', lang)}
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </div>

            {/* API KEY MODAL */}
            {showKeyModal && (
                <div className="absolute inset-0 z-[60] flex items-center justify-center p-4 animate-scaleIn" style={{ backgroundColor: 'color-mix(in srgb, #0F172A 60%, transparent)' }}>
                    <div className="rounded-3xl p-6 w-full max-w-md max-h-[90vh] overflow-y-auto animate-slideUp" style={{ backgroundColor: 'var(--brand-bg)', boxShadow: 'var(--shadow-float)' }}>
                        <div className="flex justify-between items-center mb-6">
                            <div className="flex items-center gap-3">
                                <div className="p-2 rounded-xl soft-inset-sm">
                                    <KeyIcon className="w-5 h-5" style={{ color: 'var(--accent)' }} />
                                </div>
                                <h3 className="fs-title font-bold tracking-tight uppercase" style={{ color: 'var(--text-primary)' }}>AI Settings</h3>
                            </div>
                            <button onClick={() => setShowKeyModal(false)} className="p-1 transition-colors cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
                                <XMarkIcon className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="space-y-5">
                            {/* Provider Selector */}
                            <div>
                                <label className="block fs-micro font-bold uppercase tracking-widest mb-2" style={{ color: 'var(--text-secondary)' }}>Select AI Provider</label>
                                <div className="relative group">
                                    <select
                                        value={activeProvider}
                                        onChange={(e) => handleProviderChange(e.target.value as AIProvider)}
                                        className="w-full rounded-xl px-4 pr-10 py-3 appearance-none outline-none transition-all cursor-pointer font-bold soft-inset"
                                        style={{ color: 'var(--text-primary)' }}
                                    >
                                        <option value="GEMINI">Google Gemini (AI Studio)</option>
                                        <option value="OPENAI">OpenAI (ChatGPT)</option>
                                        <option value="AGNES">Agnes AI</option>
                                        <option value="CLAUDE">Anthropic Claude</option>
                                    </select>
                                    <ChevronDownIcon className="w-4 h-4 absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none transition-colors" style={{ color: 'var(--text-secondary)' }} />
                                </div>
                            </div>

                            {/* API Key Input (placed above dynamic model selectors so entering a key immediately populates live models) */}
                            <div>
                                <label className="block fs-micro font-bold uppercase tracking-widest mb-2" style={{ color: 'var(--text-secondary)' }}>
                                    {activeProvider} API Key
                                </label>
                                <input
                                    type="password"
                                    value={apiKeyInput}
                                    onChange={(e) => setApiKeyInput(e.target.value)}
                                    placeholder={`Enter your ${activeProvider} API Key...`}
                                    className="w-full rounded-xl px-4 py-3 outline-none transition-all font-mono fs-body soft-inset"
                                    style={{ color: 'var(--text-primary)' }}
                                />
                            </div>

                            {/* Dynamic Model Selector (Google Gemini & Agnes AI) */}
                            {(activeProvider === 'GEMINI' || activeProvider === 'AGNES') && (() => {
                                const isGemini = activeProvider === 'GEMINI';
                                const modelOptions = isGemini ? geminiModels : agnesModels;
                                const selectedModel = isGemini ? geminiModel : agnesModel;
                                const hasSelectedInList = modelOptions.some(m => m.id === selectedModel);
                                const syncedAt = modelsSyncedAt[activeProvider];
                                const hasKey = Boolean(apiKeyInput.trim());

                                return (
                                    <div>
                                        <div className="flex items-center justify-between gap-2 mb-2">
                                            <label className="block fs-micro font-bold uppercase tracking-widest" style={{ color: 'var(--text-secondary)' }}>
                                                {isGemini ? 'Google Gemini Model' : 'Agnes Model'}
                                            </label>
                                            <button
                                                type="button"
                                                onClick={handleManualSyncModels}
                                                disabled={!hasKey || modelsLoading}
                                                className="fs-micro font-bold uppercase tracking-wider px-2.5 py-1 rounded-lg soft-btn flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                                                style={{ color: 'var(--accent)' }}
                                                title={lang === 'zh' ? '重新向官方 API 同步最新模型清單' : 'Refresh live model list from provider API'}
                                            >
                                                <ArrowPathIcon className={`w-3 h-3 ${modelsLoading ? 'animate-spin' : ''}`} />
                                                <span>{lang === 'zh' ? (modelsLoading ? '同步中' : '重新同步') : (modelsLoading ? 'Syncing' : 'Sync')}</span>
                                            </button>
                                        </div>
                                        <div className="relative group">
                                            <select
                                                value={selectedModel}
                                                onChange={(e) => {
                                                    const next = e.target.value;
                                                    if (isGemini) {
                                                        setGeminiModel(next);
                                                        localStorage.setItem('gemini_model', next);
                                                    } else {
                                                        setAgnesModel(next);
                                                        localStorage.setItem('agnes_model', next);
                                                    }
                                                }}
                                                disabled={modelsLoading}
                                                className="w-full rounded-xl px-4 pr-10 py-3 appearance-none outline-none transition-all cursor-pointer font-bold soft-inset truncate disabled:opacity-60"
                                                style={{ color: 'var(--text-primary)' }}
                                            >
                                                {!hasSelectedInList && selectedModel && (
                                                    <option value={selectedModel}>{selectedModel}</option>
                                                )}
                                                {modelOptions.map((m) => (
                                                    <option key={m.id} value={m.id}>
                                                        {m.label}
                                                    </option>
                                                ))}
                                            </select>
                                            <ChevronDownIcon className="w-4 h-4 absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none transition-colors" style={{ color: 'var(--text-secondary)' }} />
                                        </div>
                                        <p
                                            className="fs-micro mt-2 leading-relaxed"
                                            style={{ color: modelsSyncError ? 'var(--error)' : 'var(--text-secondary)' }}
                                        >
                                            {!hasKey
                                                ? (lang === 'zh'
                                                    ? '輸入 API Key 後將自動向官方端點列舉最新可用模型。'
                                                    : 'Enter your API Key to dynamically list the latest available models.')
                                                : modelsLoading
                                                    ? (lang === 'zh'
                                                        ? '正在同步官方最新可用模型...'
                                                        : 'Syncing latest models from provider...')
                                                    : modelsSyncError
                                                        ? modelsSyncError
                                                        : syncedAt
                                                            ? (lang === 'zh'
                                                                ? `已同步 ${modelOptions.length} 款可用模型（最新優先，自動支援備援切換）`
                                                                : `${modelOptions.length} live models synced (newest first, with automatic fallback)`)
                                                            : (lang === 'zh'
                                                                ? '點擊「重新同步」以取得最新模型清單。'
                                                                : 'Click Sync to fetch the latest model list.')}
                                        </p>
                                    </div>
                                );
                            })()}

                            {/* OpenAI Model Selector */}
                            {activeProvider === 'OPENAI' && (
                                <div>
                                    <label className="block fs-micro font-bold uppercase tracking-widest mb-2" style={{ color: 'var(--text-secondary)' }}>OpenAI Model</label>
                                    <div className="relative group">
                                        <select
                                            value={openaiModel}
                                            onChange={(e) => { setOpenaiModel(e.target.value as OpenAIModel); localStorage.setItem('openai_model', e.target.value); }}
                                            className="w-full rounded-xl px-4 pr-10 py-3 appearance-none outline-none transition-all cursor-pointer font-bold soft-inset"
                                            style={{ color: 'var(--text-primary)' }}
                                        >
                                            <option value="gpt-4o-mini">GPT-4o Mini (快速便宜 Fast & Cheap)</option>
                                        </select>
                                        <ChevronDownIcon className="w-4 h-4 absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none transition-colors" style={{ color: 'var(--text-secondary)' }} />
                                    </div>
                                </div>
                            )}

                            {/* Claude Model Selector */}
                            {activeProvider === 'CLAUDE' && (
                                <div>
                                    <label className="block fs-micro font-bold uppercase tracking-widest mb-2" style={{ color: 'var(--text-secondary)' }}>Claude Model</label>
                                    <div className="relative group">
                                        <select
                                            value={claudeModel}
                                            onChange={(e) => { setClaudeModel(e.target.value as ClaudeModel); localStorage.setItem('claude_model', e.target.value); }}
                                            className="w-full rounded-xl px-4 pr-10 py-3 appearance-none outline-none transition-all cursor-pointer font-bold soft-inset"
                                            style={{ color: 'var(--text-primary)' }}
                                        >
                                            <option value="claude-sonnet-4-6">Claude Sonnet 4.6 (平衡 Balanced)</option>
                                            <option value="claude-haiku-4-5">Claude Haiku 4.5 (快速便宜 Fast & Cheap)</option>
                                        </select>
                                        <ChevronDownIcon className="w-4 h-4 absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none transition-colors" style={{ color: 'var(--text-secondary)' }} />
                                    </div>
                                </div>
                            )}

                            <p className="fs-small leading-relaxed p-3 rounded-lg soft-inset-sm italic" style={{ color: 'var(--text-secondary)' }}>
                                {lang === 'zh'
                                    ? "您的 Key 將加密儲存於當前瀏覽器中，不會傳送至我們的伺服器。"
                                    : "Your key is stored locally in your browser and is never sent to our servers."}
                            </p>

                            <div className="flex flex-col gap-3 pt-2">
                                <button
                                    onClick={handleSaveKey}
                                    disabled={!apiKeyInput.trim()}
                                    className="w-full text-white fs-body font-bold uppercase tracking-widest py-3 rounded-xl soft-accent-btn disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                                    style={{ backgroundColor: 'var(--accent)' }}
                                >
                                    {lang === 'zh' ? "儲存配置並分析" : "Save & Analyze"}
                                </button>
                                <a
                                    href={activeProvider === 'GEMINI' ? "https://aistudio.google.com/app/apikey" : activeProvider === 'AGNES' ? "https://apihub.agnes-ai.com" : activeProvider === 'CLAUDE' ? "https://console.anthropic.com/settings/keys" : "https://platform.openai.com/api-keys"}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="fs-micro text-center font-bold transition-colors"
                                    style={{ color: 'var(--accent)' }}
                                >
                                    {lang === 'zh' ? `獲取 ${activeProvider} Key ？` : `Get ${activeProvider} Key ?`}
                                </a>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default ResultsPanel;