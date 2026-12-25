import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import type { WeibullResult, Language, AIProvider, GeminiModel, AgnesModel, OpenAIModel, ClaudeModel, GroupDataset, AIModelOption } from "../types";

export const AGNES_API_BASE = 'https://apihub.agnes-ai.com/v1';

// Built-in fallback seeds used ONLY before the first live model sync succeeds
// (e.g. when no API key is entered yet or offline on first launch). Once a live
// list is fetched from the provider API, it completely supersedes these seeds.
export const DEFAULT_GEMINI_MODELS: AIModelOption[] = [
    { id: 'gemini-3.8-flash', label: 'gemini-3.8-flash' },
    { id: 'gemini-3.7-flash', label: 'gemini-3.7-flash' },
    { id: 'gemini-3.1-pro-preview', label: 'gemini-3.1-pro-preview' },
    { id: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite' },
];

export const DEFAULT_AGNES_MODELS: AIModelOption[] = [
    { id: 'agnes-3.0-flash', label: 'agnes-3.0-flash' },
];

/* --- Live model discovery & ranking ----------------------------------------
   Both Google AI Studio and Agnes AI roll out and retire models frequently.
   We query each provider's live catalog endpoint, filter out non-text models
   (image/video/audio/embedding/TTS/etc.) that cannot run Weibull text analysis,
   and sort newest stable models first so the dropdown always reflects reality. */

// Models incompatible with text-only generateContent + systemInstruction calls.
const GEMINI_NON_TEXT_RE = /(?:^|[-_])(embed|embedding|imagen|veo|lyria|aqa|tts|live|image|img|audio|video|robotics|computer-use|deep-research|transcribe|whisper|music|speech|bison|gecko|gemma|learnlm|nano-banana)(?:$|[-_])/i;

// Agnes exposes text, image, and video models on the same /v1/models endpoint;
// filter out non-chat modalities so every dropdown entry works with /chat/completions.
const AGNES_NON_TEXT_RE = /(?:^|[-_])(image|img|video|vid|audio|tts|stt|embed|embedding|whisper|music|speech|diffusion|flux|veo|sora|wan)(?:$|[-_])/i;

const DATED_SNAPSHOT_RE = /(?:^|[-_])(00\d|\d{2}-\d{2}|\d{4}|\d{8})(?:$|[-_])/;
const PREVIEW_TAG_RE = /(?:^|[-_])(preview|exp|experimental|beta|alpha)(?:$|[-_])/i;

const extractModelVersion = (id: string): [number, number] => {
    const match = id.match(/(?:^|[-_])(\d+)(?:\.(\d+))?(?:$|[-_])/);
    if (!match) return [0, 0];
    return [parseInt(match[1], 10), match[2] ? parseInt(match[2], 10) : 0];
};

const tierRank = (id: string): number => {
    const lower = id.toLowerCase();
    if (/(?:^|[-_])lite(?:$|[-_])/.test(lower)) return 2;
    if (/(?:^|[-_])flash(?:$|[-_])/.test(lower)) return 0;
    return 1;
};

export const compareModelOptions = (
    a: AIModelOption & { created?: number },
    b: AIModelOption & { created?: number },
    preferredPrefix?: string
): number => {
    if (preferredPrefix) {
        const aPref = a.id.toLowerCase().startsWith(preferredPrefix) ? 1 : 0;
        const bPref = b.id.toLowerCase().startsWith(preferredPrefix) ? 1 : 0;
        if (aPref !== bPref) return bPref - aPref;
    }

    const [aMaj, aMin] = extractModelVersion(a.id);
    const [bMaj, bMin] = extractModelVersion(b.id);
    if (aMaj !== bMaj) return bMaj - aMaj;
    if (aMin !== bMin) return bMin - aMin;

    // Prefer evergreen -latest aliases ahead of other unversioned IDs
    const aLatest = /(?:^|[-_])latest$/i.test(a.id) ? 1 : 0;
    const bLatest = /(?:^|[-_])latest$/i.test(b.id) ? 1 : 0;
    if (aLatest !== bLatest) return bLatest - aLatest;

    // Prefer rolling aliases over pinned date/revision snapshots
    const aDated = DATED_SNAPSHOT_RE.test(a.id) ? 1 : 0;
    const bDated = DATED_SNAPSHOT_RE.test(b.id) ? 1 : 0;
    if (aDated !== bDated) return aDated - bDated;

    // Prefer GA/stable over preview/experimental
    const aPreview = PREVIEW_TAG_RE.test(a.id) ? 1 : 0;
    const bPreview = PREVIEW_TAG_RE.test(b.id) ? 1 : 0;
    if (aPreview !== bPreview) return aPreview - bPreview;

    // Within same version & stability: flash → pro/standard → lite
    const aTier = tierRank(a.id);
    const bTier = tierRank(b.id);
    if (aTier !== bTier) return aTier - bTier;

    if (typeof a.created === 'number' && typeof b.created === 'number' && a.created !== b.created) {
        return b.created - a.created;
    }

    return a.id.localeCompare(b.id);
};

const formatModelLabel = (id: string, displayName?: string): string => {
    const cleanDisplay = displayName?.trim();
    if (!cleanDisplay || cleanDisplay.toLowerCase() === id.toLowerCase()) {
        return id;
    }
    return `${cleanDisplay} (${id})`;
};

export const fetchGeminiModels = async (apiKey: string, signal?: AbortSignal): Promise<AIModelOption[]> => {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey) throw new Error("API Key is required.");

    const ai = new GoogleGenAI({ apiKey: trimmedKey });
    const pager = await ai.models.list({
        config: {
            pageSize: 100,
            queryBase: true,
            abortSignal: signal,
        },
    });

    const generateCapable: AIModelOption[] = [];
    const seen = new Set<string>();
    const MAX_MODELS = 500;

    for await (const model of pager) {
        if (signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
        }
        const id = (model.name || '').replace(/^models\//, '').trim();
        if (!id || seen.has(id)) continue;

        const actions = model.supportedActions ?? [];
        if (actions.length > 0 && !actions.includes('generateContent')) continue;

        seen.add(id);
        generateCapable.push({
            id,
            label: formatModelLabel(id, model.displayName),
            description: model.description,
        });

        if (generateCapable.length >= MAX_MODELS) break;
    }

    const textModels = generateCapable.filter(m => !GEMINI_NON_TEXT_RE.test(m.id));
    const finalList = textModels.length > 0 ? textModels : generateCapable;
    finalList.sort((a, b) => compareModelOptions(a, b, 'gemini-'));
    return finalList;
};

export const fetchAgnesModels = async (apiKey: string, signal?: AbortSignal): Promise<AIModelOption[]> => {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey) throw new Error("API Key is required.");

    const resp = await fetch(`${AGNES_API_BASE}/models`, {
        method: 'GET',
        headers: {
            'Authorization': `Bearer ${trimmedKey}`,
        },
        signal,
    });

    if (!resp.ok) {
        const errBody = await resp.text().catch(() => '');
        throw httpError(resp.status, errBody);
    }

    const json = await resp.json();
    const rawItems: any[] = Array.isArray(json)
        ? json
        : (Array.isArray(json?.data) ? json.data : (Array.isArray(json?.models) ? json.models : []));

    type AgnesModelEntry = AIModelOption & { created?: number; isNonText: boolean };
    const parsed: AgnesModelEntry[] = [];
    const seen = new Set<string>();

    for (const item of rawItems) {
        const id = String(item?.id ?? item?.name ?? '').trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);

        const displayName = typeof item?.display_name === 'string'
            ? item.display_name
            : (typeof item?.displayName === 'string' ? item.displayName : undefined);

        const typeHint = [
            item?.type,
            item?.modality,
            item?.category,
            ...(Array.isArray(item?.modalities) ? item.modalities : []),
            ...(Array.isArray(item?.output_modalities) ? item.output_modalities : []),
        ].filter(Boolean).join(' ').toLowerCase();

        // Explicit modality metadata beats regex; if output_modalities includes 'text' keep it.
        const explicitlyTextOnlyOrChat = /\btext\b|\bchat\b|\bllm\b/.test(typeHint);
        const explicitlyNonText = !explicitlyTextOnlyOrChat && /\b(image|video|audio|tts|stt|embedding|whisper|music)\b/.test(typeHint);
        const isNonText = explicitlyNonText || AGNES_NON_TEXT_RE.test(id);

        parsed.push({
            id,
            label: formatModelLabel(id, displayName),
            description: typeof item?.description === 'string' ? item.description : undefined,
            created: typeof item?.created === 'number' ? item.created : undefined,
            isNonText,
        });
    }

    const textModels = parsed.filter(m => !m.isNonText);
    const finalEntries = textModels.length > 0 ? textModels : parsed;
    finalEntries.sort((a, b) => compareModelOptions(a, b, 'agnes-'));

    return finalEntries.map(({ id, label, description }) => ({ id, label, description }));
};

export const fetchProviderModels = async (
    provider: 'GEMINI' | 'AGNES',
    apiKey: string,
    signal?: AbortSignal
): Promise<AIModelOption[]> => {
    return provider === 'GEMINI'
        ? fetchGeminiModels(apiKey, signal)
        : fetchAgnesModels(apiKey, signal);
};

/* --- Transient-failure retry ------------------------------------------------
   Provider APIs return capacity errors that clear on their own — the common one
   is Gemini's 503 UNAVAILABLE ("This model is currently experiencing high
   demand. Spikes in demand are usually temporary."), which is a server-side
   throttle and NOT a bad model name (that would be 404 NOT_FOUND). Google's own
   guidance for these is exponential backoff, so retryable errors are retried
   here before surfacing anything to the user. Permanent errors (401 bad key,
   404 unknown model, 400 bad request) bypass the retry entirely so the user
   still gets the real cause immediately. */
const MAX_ATTEMPTS = 4;                     // 1 initial call + 3 retries
const RETRY_DELAYS_MS = [1000, 2000, 4000]; // gap before attempt 2, 3, 4

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const isRetryable = (error: any): boolean => {
    const status = error?.status ?? error?.code ?? error?.response?.status;
    if (typeof status === 'number' && [408, 429, 500, 502, 503, 504].includes(status)) return true;
    const msg = String(error?.message ?? error ?? '');
    return /(UNAVAILABLE|RESOURCE_EXHAUSTED|INTERNAL|overloaded|high demand|temporarily|rate limit|Too Many Requests|fetch failed|network error|ECONNRESET|ETIMEDOUT)/i.test(msg);
};

const withRetry = async <T>(provider: AIProvider, run: () => Promise<T>, attempts: number = MAX_ATTEMPTS): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
        try {
            return await run();
        } catch (error: any) {
            if (attempt >= attempts || !isRetryable(error)) throw error;
            const wait = RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)];
            console.warn(`${provider}: transient failure on attempt ${attempt}/${attempts}, retrying in ${wait}ms —`, error?.message ?? error);
            await sleep(wait);
        }
    }
};

/* --- Dynamic model fallback -------------------------------------------------
   A single model can be throttled (503) or retired (404 / 403). We build the
   fallback chain dynamically from the user's selected model followed by up to
   3 live/cached models from the same provider. If every candidate is unavailable
   (e.g., stale cache after months away), we refresh the live catalog once and
   retry with the newest untried model. */
const BACKUP_MAX_ATTEMPTS = 2; // 1 initial call + 1 retry

const attemptsForChainIndex = (index: number): number =>
    index === 0 ? MAX_ATTEMPTS : index === 1 ? BACKUP_MAX_ATTEMPTS : 1;

export const buildFallbackChain = (primary: string, candidates: string[] = [], maxBackups: number = 3): string[] => {
    const chain: string[] = [];
    const seen = new Set<string>();
    const add = (id: string) => {
        const trimmed = id?.trim();
        if (!trimmed || seen.has(trimmed)) return;
        seen.add(trimmed);
        chain.push(trimmed);
    };
    add(primary);
    for (const candidate of candidates) {
        if (chain.length >= 1 + maxBackups) break;
        add(candidate);
    }
    return chain;
};

// "This model won't serve you right now, try another name" — distinct from a
// malformed request, which must not cascade through every backup.
const isModelUnavailable = (error: any): boolean => {
    const status = error?.status ?? error?.code ?? error?.response?.status;
    if (status === 404 || status === 403) return true;
    return /(is not found|not supported|NOT_FOUND|PERMISSION_DENIED|does not have access|model_not_found|does not exist)/i.test(String(error?.message ?? ''));
};

// Anything that justifies both retrying and, if that keeps failing, swapping the
// model. Auth/validation errors are excluded so the real cause surfaces at once.
const isFallbackWorthy = (error: any): boolean => isRetryable(error) || isModelUnavailable(error);

const withFallback = async <T>(
    provider: AIProvider,
    models: string[],
    run: (model: string) => Promise<T>,
    onBackupAttempt?: () => void
): Promise<T> => {
    for (let i = 0; i < models.length; i++) {
        const model = models[i];
        if (i > 0) onBackupAttempt?.();
        try {
            const value = await withRetry(provider, () => run(model), attemptsForChainIndex(i));
            if (i > 0) console.warn(`${provider}: served by fallback model ${model} (primary ${models[0]} unavailable)`);
            return value;
        } catch (error: any) {
            if (i === models.length - 1 || !isFallbackWorthy(error)) throw error;
            console.warn(`${provider}: ${model} failed, falling back to ${models[i + 1]} —`, error?.message ?? error);
        }
    }
    throw new Error(`${provider}: no model available in the chain.`);
};

// REST providers (Agnes / Claude) go through fetch, so carry the HTTP status on
// the error object — the retry guard keys off it instead of parsing the body.
const httpError = (status: number, body: string) => {
    const error: any = new Error(`API ${status}: ${body}`);
    error.status = status;
    return error;
};

export const analyzeWithAI = async (
    groupsOrResult1: GroupDataset[] | WeibullResult | null,
    result2: WeibullResult | null,
    isMultiMode: boolean,
    lang: Language,
    apiKey: string,
    provider: AIProvider = 'GEMINI',
    geminiModel: GeminiModel = DEFAULT_GEMINI_MODELS[0].id,
    openaiModel: OpenAIModel = 'gpt-4o-mini',
    claudeModel: ClaudeModel = 'claude-sonnet-4-6',
    label1: string = 'Group A',
    label2: string = 'Group B',
    agnesModel: AgnesModel = DEFAULT_AGNES_MODELS[0].id,
    fallbackModels: string[] = []
) => {
    if (!apiKey) throw new Error("API Key is required.");

    const isZh = lang === 'zh';
    let prompt = '';

    // Language gate: output must be single-language, matching the UI locale.
    // Technical terms (Beta, Eta, MTTF, R²) may stay in English even in zh mode.
    const languageRule = isZh
        ? "**CRITICAL: You MUST respond entirely in Traditional Chinese (繁體中文). Do NOT append English translations or bilingual paragraphs. Technical terms (e.g. Beta, Eta, MTTF, R²) may remain in English."
        : "**CRITICAL: You MUST respond entirely in English. Do NOT include any Chinese text.";

    const systemInstruction = isZh
        ? "你是一位資深的可靠度工程專家。請全程使用繁體中文回答，不要附中英文對照或英文翻譯段落；專有名詞（如 Beta、Eta、MTTF、R²）可保留英文。"
        : "You are a senior Reliability Engineer. Always respond entirely in English; do not include any Chinese text.";

    let activeGroups: { label: string; result: WeibullResult }[] = [];

    if (Array.isArray(groupsOrResult1)) {
        activeGroups = groupsOrResult1
            .filter(g => g.result !== null)
            .map(g => ({ label: g.label, result: g.result! }));
    } else {
        if (groupsOrResult1) activeGroups.push({ label: label1, result: groupsOrResult1 });
        if (isMultiMode && result2) activeGroups.push({ label: label2, result: result2 });
    }

    if (activeGroups.length === 0) {
        throw new Error("No results to analyze.");
    }

    if (activeGroups.length > 1) {
        const groupSummaries = activeGroups.map(g => `
Dataset: ${g.label}
- Beta (Shape): ${g.result.beta.toFixed(4)}
- Eta (Scale): ${g.result.eta.toFixed(4)}
- MTTF: ${g.result.mttf.toFixed(4)}
- R²: ${g.result.rSquared.toFixed(4)}
`).join('\n');

        prompt = `
I have performed a comparative Weibull Analysis on ${activeGroups.length} datasets (${activeGroups.map(g => g.label).join(' vs ')}).

${groupSummaries}

As a Senior Reliability Engineer, provide a comprehensive comparative analysis across all datasets:
1. Compare failure modes (based on Beta). Which dataset is aging/wearing out faster?
2. Compare characteristic life (Eta) and MTTF. Which dataset demonstrates the longest life?
3. Overall Reliability Ranking: Rank the datasets from most reliable to least reliable.
4. Suggest potential root causes for observed differences (e.g. material variation, process changes, stress levels).

Important: Do NOT use LaTeX math symbols (e.g. $\\beta$). Use plain text (e.g. Beta) or Unicode (e.g. R²).

${languageRule}`;
    } else {
        const g = activeGroups[0];
        prompt = `
I have performed a Weibull Analysis on dataset: ${g.label}.
Results:
- Beta (Shape): ${g.result.beta.toFixed(4)}
- Eta (Scale): ${g.result.eta.toFixed(4)}
- MTTF: ${g.result.mttf.toFixed(4)}
- R²: ${g.result.rSquared.toFixed(4)}

Provide a technical analysis:
1. Interpret Beta (infant mortality, random, wear-out).
2. Explain Eta and MTTF.
3. Comment on fit quality (R²).
4. One actionable recommendation.

Important: Do NOT use LaTeX math symbols (e.g. $\\beta$). Use plain text (e.g. Beta) or Unicode (e.g. R²).

${languageRule}`;
    }

    let attemptedBackups = 0;

    try {
        if (provider === 'GEMINI') {
            const ai = new GoogleGenAI({ apiKey });
            const runGemini = async (model: string) => {
                const response = await ai.models.generateContent({
                    model,
                    contents: prompt,
                    config: {
                        systemInstruction
                    }
                });
                return response.text;
            };

            const seedCandidates = fallbackModels.length > 0
                ? fallbackModels
                : DEFAULT_GEMINI_MODELS.map(m => m.id);
            const chain = buildFallbackChain(geminiModel, seedCandidates, 3);

            try {
                return await withFallback(provider, chain, runGemini, () => { attemptedBackups++; });
            } catch (error: any) {
                if (isModelUnavailable(error)) {
                    const liveModels = await fetchGeminiModels(apiKey).catch(() => [] as AIModelOption[]);
                    const fresh = liveModels.find(m => !chain.includes(m.id));
                    if (fresh) {
                        attemptedBackups++;
                        console.warn(`${provider}: refreshed live catalog and retrying with ${fresh.id}`);
                        return await runGemini(fresh.id);
                    }
                }
                throw error;
            }
        } else if (provider === 'AGNES') {
            const runAgnes = async (model: string) => {
                const resp = await fetch(`${AGNES_API_BASE}/chat/completions`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
                    body: JSON.stringify({
                        model,
                        messages: [
                            {
                                role: "system",
                                content: systemInstruction
                            },
                            { role: "user", content: prompt }
                        ],
                        max_tokens: 8192
                    })
                });
                if (!resp.ok) {
                    const errBody = await resp.text().catch(() => '');
                    throw httpError(resp.status, errBody);
                }
                const data = await resp.json();
                const content = data.choices?.[0]?.message?.content;
                if (content) return content;
                const refusal = data.choices?.[0]?.message?.refusal;
                if (refusal) throw new Error(isZh ? `模型拒絕回應: ${refusal}` : `Model refused: ${refusal}`);
                const snippet = JSON.stringify(data).slice(0, 500);
                throw new Error(isZh
                    ? `API 回傳異常，前500字元: ${snippet}`
                    : `Unexpected API response (first 500 chars): ${snippet}`);
            };

            const chain = buildFallbackChain(agnesModel, fallbackModels, 2);

            try {
                return await withFallback(provider, chain, runAgnes, () => { attemptedBackups++; });
            } catch (error: any) {
                if (isModelUnavailable(error)) {
                    const liveModels = await fetchAgnesModels(apiKey).catch(() => [] as AIModelOption[]);
                    const fresh = liveModels.find(m => !chain.includes(m.id));
                    if (fresh) {
                        attemptedBackups++;
                        console.warn(`${provider}: refreshed live catalog and retrying with ${fresh.id}`);
                        return await runAgnes(fresh.id);
                    }
                }
                throw error;
            }
        } else if (provider === 'OPENAI') {
            return await withRetry(provider, async () => {
                const openai = new OpenAI({ apiKey, dangerouslyAllowBrowser: true });
                const response = await openai.chat.completions.create({
                    model: openaiModel,
                    messages: [
                        {
                            role: "system",
                            content: systemInstruction
                        },
                        { role: "user", content: prompt }
                    ],
                    // Was 500 — a leftover from an early smoke test, roughly 375
                    // words, which truncated the four-section analysis mid-report
                    // with no visible warning (finish_reason is not inspected).
                    // Now matches Claude's budget; Agnes' 8192 is the outlier.
                    max_tokens: 1024
                });
                return response.choices[0].message.content;
            });
        } else if (provider === 'CLAUDE') {
            return await withRetry(provider, async () => {
                const resp = await fetch('https://api.anthropic.com/v1/messages', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-api-key': apiKey,
                        'anthropic-version': '2023-06-01'
                    },
                    body: JSON.stringify({
                        model: claudeModel,
                        max_tokens: 1024,
                        system: systemInstruction,
                        messages: [{ role: "user", content: prompt }]
                    })
                });
                if (!resp.ok) {
                    const errBody = await resp.text().catch(() => '');
                    throw httpError(resp.status, errBody);
                }
                const data = await resp.json();
                const content = data.content?.[0]?.text;
                if (content) return content;
                const snippet = JSON.stringify(data).slice(0, 500);
                throw new Error(isZh
                    ? `API 回傳異常，前500字元: ${snippet}`
                    : `Unexpected API response (first 500 chars): ${snippet}`);
            });
        }
    } catch (error: any) {
        console.error(`${provider} API Error:`, error);
        const msg = error.message || "Unknown error";
        // A capacity/availability error that survived the retries (and any
        // dynamic backup chain) deserves a plain-language note instead of
        // only the raw provider JSON envelope.
        const fallbackNote = attemptedBackups > 0
            ? (isZh
                ? `，並已嘗試 ${attemptedBackups} 個備援模型`
                : ` and tried ${attemptedBackups} fallback model${attemptedBackups > 1 ? 's' : ''}`)
            : '';
        const hint = isFallbackWorthy(error)
            ? (isZh
                ? `（供應商暫時性錯誤或模型不可用，已自動重試 ${MAX_ATTEMPTS - 1} 次${fallbackNote}仍未成功）`
                : ` (transient provider error or unavailable model — retried ${MAX_ATTEMPTS - 1} times${fallbackNote} without success)`)
            : '';
        throw new Error(isZh
            ? `無法生成 AI 分析報告 (${provider})${hint}: ${msg}`
            : `Failed to generate AI analysis (${provider})${hint}: ${msg}`);
    }
};
