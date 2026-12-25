# Development Log — Weibull AI Analyst

> **Systematic development history based on MECE principles**

## 📅 2026-12-25 — Phase 18: Dynamic Live Model Enumeration for Google Gemini (AI Studio) & Agnes AI

### Overview
Replaced the hardcoded model pinning for both Google AI Studio (Gemini) and Agnes AI with live, API-backed model discovery so the AI Settings dropdown automatically stays in sync as providers release new models or retire older ones.

### Changes
- **Flexible model types (`src/types.ts`)**: Widened `GeminiModel` to `string`, added `AgnesModel = string` and `AIModelOption` (`{ id, label, description? }`), and removed the hardcoded `GeminiBackupModel` literal union.
- **Live catalog discovery (`src/services/aiService.ts`)**:
  - `fetchGeminiModels(apiKey, signal)`: Queries `@google/genai` `ai.models.list({ config: { pageSize: 100, queryBase: true, abortSignal } })`, requires `generateContent` support, filters out incompatible non-text/non-`systemInstruction` families (embedding, Imagen, Veo, Lyria, TTS, audio, image, live, robotics, Gemma, etc., with safe fallback if filtering empties the list), deduplicates, and sorts newest-first via `compareModelOptions`.
  - `fetchAgnesModels(apiKey, signal)`: Queries `GET https://apihub.agnes-ai.com/v1/models` with `Authorization: Bearer <key>`, filters out non-chat modalities (image, video, audio, embedding, etc., respecting explicit modality metadata when present), deduplicates, and sorts newest-first.
  - **Dynamic fallback & 404 catalog auto-recovery**: Replaced the hardcoded `GEMINI_BACKUP_MODELS` array with `buildFallbackChain(primary, liveOrCachedModels)` for both Gemini (up to 3 backups) and Agnes (up to 2 backups). If every candidate in the chain fails with `isModelUnavailable` (404 / 403), `analyzeWithAI` refreshes the provider's live catalog once and retries with the newest untried model.
- **AI Settings UI (`src/components/ResultsPanel.tsx`)**:
  - Added live-synced model dropdowns for both `GEMINI` and `AGNES`, with `localStorage` catalog caching (`gemini_models_cache` / `agnes_models_cache`), automatic background sync when opening Settings or entering/changing an API key (with `AbortController` cancellation and 600ms typing debounce), and a manual Sync/Refresh (`ArrowPathIcon`) button.
  - Moved the API Key input above the Model selector so entering a key naturally populates the live model menu immediately below it; auto-selects the newest live model if a previously saved model was retired.
  - Added a compact active provider/model bar on the AI Insights card and made the modal body vertically scrollable (`max-h-[90vh] overflow-y-auto`) for small mobile viewports.

### Verification
- `npx tsc --noEmit` → 0 errors; `npm run build` → exit 0 (PWA precache regenerated).
- Unit test probe verified `compareModelOptions` ordering, `buildFallbackChain` deduplication/capping, `fetchGeminiModels` & `fetchAgnesModels` non-text filtering and sorting, and Agnes 404 retired-model live catalog auto-recovery.

---

## 📅 2026-09-24 — Phase 17: Single-Language AI Output, Latest Built-in Models & Chrome-Free Chart Labels

### Overview
Removed the last three sources of mixed Chinese/English output and of decorative box chrome, and pinned the two built-in providers to their latest models. The bilingual look was never a model behaviour: `aiService.ts` explicitly ordered it ("respond in BOTH languages") in both prompt templates and in all four provider system instructions, so the fix was to delete the mandate and gate the language on the UI locale. Exported content and the on-chart marker labels were then brought in line with the same single-language / chrome-free ruleset.

### Changes
- **Single-language AI mandate removed (`aiService.ts`)**: the two prompt templates previously ended with `**CRITICAL: You MUST respond in BOTH languages.**` (Chinese paragraph + English paragraph) and each provider call passed a hardcoded bilingual system instruction. Both are replaced by locale-keyed `languageRule` / `systemInstruction` consts shared by all four providers: zh → Traditional Chinese only (Beta / Eta / MTTF / R² may stay English), en → English only. The rule is stated as a prohibition ("do NOT append English translations / do NOT include any Chinese text"), which proved more reliable than a positive instruction alone.
- **Model pinning**: `GeminiModel` in `types.ts` narrowed to `'gemini-3.8-flash'` (3.6 / 3.5 / 2.5 removed); Agnes identifier in `aiService.ts` bumped `agnes-2.5-flash` → `agnes-3.0-flash`. With a single Gemini option the "Gemini Model" dropdown became dead UI, so it was removed from the AI Settings modal along with its `gemini_model` localStorage read/write — the model is now a component constant, which also retires the stale-key hazard (an old `gemini-3.6-flash` in storage could otherwise have been sent to the API).
- **Transient-error retry (503 / 429 / 5xx)**: pinning Gemini to one model removed the user's escape hatch when that model is capacity-throttled, and a real 503 surfaced as the raw SDK envelope (`{"error":{"code":503,"message":"This model is currently experiencing high demand…","status":"UNAVAILABLE"}}`) in the panel. Diagnosis first: a 503 UNAVAILABLE on a *valid* model is a Google-side throttle, not a bad model name — an unknown model returns 404 NOT_FOUND — so the correct response is backoff, not a model change. `aiService.ts` now wraps **every** provider call in `withRetry` (4 attempts, 1s / 2s / 4s exponential backoff) that engages only for retryable failures: HTTP 408 / 429 / 500 / 502 / 503 / 504, `UNAVAILABLE` / `RESOURCE_EXHAUSTED` / `INTERNAL`, "high demand" / "overloaded" / "temporarily" / "rate limit", and network errors (`fetch failed`, `ECONNRESET`, `ETIMEDOUT`). Permanent failures (401 invalid key, 404 unknown model, 400 bad request) bypass the retry so the real cause still appears immediately. The two `fetch` providers (Agnes / Claude) now throw through a new `httpError()` helper that carries the HTTP status on the error object, so the guard keys off `status` rather than guessing from response bodies. If the retries are exhausted the message gains a plain-language note instead of only the JSON dump.
- **Gemini fallback chain (`gemini-3.8-flash` → `gemini-3.7-flash` → `gemini-3.1-pro-preview` → `gemini-3.5-flash-lite`)**: a single pinned model is a single point of failure — a 503 outlives any sane retry budget, and a retired or access-restricted name fails permanently. `withFallback()` therefore walks the chain in the order given once a model has burned its retry budget. Two predicates keep this tight: `isRetryable` (capacity — 408/429/5xx, `UNAVAILABLE` / `RESOURCE_EXHAUSTED` / `INTERNAL`, "high demand" / "overloaded") and `isModelUnavailable` (404 NOT_FOUND for a retired name, 403 PERMISSION_DENIED for a preview the key cannot reach); their union `isFallbackWorthy` gates both retrying and swapping, so 400/401 validation errors neither retry nor cascade — a bad key still fails on the first call. Budgets are deliberately asymmetric and decay down the chain: the primary keeps the full 4 attempts (1s / 2s / 4s gaps), the first substitute gets one retry (1s), and deeper positions get a single attempt each (`attemptsForChainIndex`). With four models that bounds the worst case at ~8s of waiting and still tries every model once — a uniform budget would push a real outage past 20s of spinner time for models at position 3 that are unlikely to behave differently from position 2 in the same second. `GeminiBackupModel` was added to `types.ts` and the AI-settings option now reads `Google Gemini (gemini-3.8-flash + 3 fallbacks)` so the chain is discoverable. Provenance is logged via `console.warn` (which model actually served) rather than injected into the analysis text, which would pollute the exported report.
- **OpenAI output budget typo fixed**: the OpenAI branch passed `max_tokens: 500` (≈375 English words, far less in Chinese) — a leftover from an early smoke test — while Agnes was given 8192 and Claude 1024. Since `finish_reason` is never inspected, a long four-section answer was silently truncated mid-sentence and looked like a model defect. Now 1024, matching Claude; Agnes' 8192 remains the deliberate outlier.
- **Text export localized (`App.tsx` `handleExport`)**: the downloaded `.txt` was hardcoded English end-to-end (title, `Generated`, `Mode`, `Infant/Random/Wear-out`, `DATASET`, parameter labels, `Time/Status/Rank`, `Failure/Suspension`, AI section header). It now switches on `lang`, reusing the shared locale keys where they exist (`results.metrics.infant/random/wearout`) and formatting the timestamp with `zh-TW` / `en-US` accordingly.
- **Stale analysis invalidation (`ResultsPanel.tsx`)**: since the AI text is now language-bound, switching the UI language clears the previous analysis (a `lang`-watching effect) so in-app display and exports can never mix locales; the user regenerates with one click. A duplicated `handleSetAiAnalysis(...)` call in the success path was removed at the same time.
- **Chrome-free chart labels (UI + report)**: the draggable `R=0.95 @ t=…` and `R(η)=e⁻¹≈… @ η=…` overlays carried a colored 1px border, a translucent fill and a drop shadow. All three are gone in both surfaces — the UI overlay (`WeibullChart.tsx` inline style, plus the now-meaningless `px-2 py-0.5 rounded` classes) and the report (`.chart-label` CSS rules and the inline `border:1px solid ${l.color}` in the label markup). What remains is colored text anchored by the same `d2p` positioning, so the drag behaviour and the report's drag script are untouched.
- **Draggable Weibull formula box (UI)**: the `Group A: R(t) = e^-(t/η)^β` conclusion was a Plotly annotation pinned at paper `x:0.98 / y:0.98`, so it could sit on top of the fitted curve with no way to move it. It is now an HTML overlay inside `.chart-frame`, reusing the existing label drag machinery verbatim — same `handleLabelMouseDown` / `dragRef` / `labelOffsetsRef` path, keyed by its own id (`weibull-formula`), so no second drag implementation exists. Only the default anchor differs: `refreshFormulaPosition()` derives it from `xaxis._offset + xaxis._length - offsetWidth - 10` / `yaxis._offset + 6` (i.e. the same visual spot as the old paper coordinates, independent of group count) and adds the stored drag offset; it is refreshed on `plotly_relayout`, on the chart-type/data effect and in `onInitialized`, so the box tracks plot resizes. Markup parity is kept deliberately: the nested `e<sup>-(t/η)<sup>β</sup></sup>` construction, the `FS.annotation` size (dropping to `FS.base` above two groups), the 6px padding and the light box styling all match the annotation it replaces. Unlike the point labels this box keeps its border on purpose — it is a container, and turning it into bare text over the traces would hurt legibility. Note the exported report never had this box (`captureChart` clears `annotations` for RELIABILITY and carries only the R=0.95 / η overlays), so the change is UI-only and the report is untouched.
- **Un-boxing boundary**: the borderless rule applies to point labels only. The group legend and Plotly tooltips stay boxed, and so does the formula box — it is a container, not a label, and bare text layered over the traces would cost legibility.

### Verification
- `npx tsc --noEmit` → 0 errors; `npm run build` → exit 0.
- Grep over `src/` for `gemini-3.6`, `gemini-3.5`, `gemini-2.5`, `agnes-2.5`, `gemini_model`, `setGeminiModel` → no matches (no dead references or orphaned persistence reads).
- Report label markup/CSS re-read after edit: `.chart-label` keeps only positioning/typography/`cursor:grab`, and the per-label inline style carries `color` only — the report's `mousedown` drag handler keys off the `.chart-label` class and `ol-` id, both retained.
- Retry/fallback orchestration exercised with a throwaway probe (fake providers, real constants, deleted afterwards). Rather than only reading the code, the probe asserted the attempt counts: (A) primary throttled → 4 calls on `gemini-3.8-flash` then 2 on `gemini-3.1-pro-preview`, served by the backup after ~8s; (B) HTTP 400 invalid key → **1** call, no retry, no fallback, real cause surfaced immediately; (C) HTTP 404 retired name → 1 call then straight to the next model (no retry, since 404 is not retryable); (D) full chain throttled → `3.8-flash` ×4 → `3.1-pro-preview` ×2 → `3.5-flash-lite` ×1, served by the second backup; (E) all three down → the last error surfaces with `status: 503` intact, so the plain-language hint still fires. Together these confirm the asymmetric budgets and that validation errors are not multiplied across models.
- SDK error shape confirmed live (not assumed): `@google/genai` throws `ApiError` with `status` as a **number** (verified 400 for an invalid key), so the numeric branch of the retry guard is the one that fires for 503 — and the invalid-key case is correctly classified non-retryable.

---



## 📅 2026-09-23 — Phase 16: Report Restyle to the In-App Design System

### Overview
Brought the exported HTML report onto the same Inset-Focus soft-UI language, heavy-neutral palette, navy primary and unified type scale as the app (the report previously kept its own lighter Tailwind-gray look with a dark title, 20px mono KPI numbers and a blue AI box), while deliberately keeping the 3:2 chart cells and single-A4 fit — and flattening the neumorphic shadows under `@media print` so they don't band on laser printers.

### Changes
- **Report token mirror**: the report `<style>` opens with its own self-contained `:root` (`--rpt-bg #E3E5E9 / --rpt-text #1E222B / --rpt-muted #59616E / --rpt-border rgba(30,34,43,.14) / --rpt-primary #1E3A5F / --rpt-primary-light #2C4A6E / --rpt-accent #3B82F6 / success-warning-error` plus `--rpt-shadow-raised / -sm / -inset` copied from the app recipes). It mirrors the app SSOT by value because the exported file must stand alone with no access to `index.css` — the two layers are kept in sync by convention, not by reference.
- **Bug fix as part of the pass**: `.summary-box .val` pointed at `var(--accent-interactive)`, which was never defined inside the report (dead reference — values fell back to inherited text color). Now `var(--rpt-accent)`; `.chart-caption .num` had the same hole and is fixed likewise.
- **KPI parity with the app**: `.metrics-tile .stat .v` 20px mono → 16px Inter `font-weight:900` (the same "weight, not size" emphasis the app adopted in Phase 15); `.grp-sub` 11.5→12px medium for the fs-small step.
- **Soft-UI card language**: Key-Parameters tile and AI box become borderless inset wells (`12px` radius + inset shadow, background = page substrate); summary boxes become borderless raised cards (`12px` radius + raised-sm shadow); chart cells/img keep hairline borders but gain the raised-sm shadow; section `h2` dividers move to the token border; table header moves to the app's micro-step (10px uppercase) on a neutral tint, body text to 12px; `h1` becomes the navy primary at 22px; footer becomes the micro-step uppercase treatment matching the app's global footer.
- **Print rule**: `@media print` drops the page to a white sheet, removes all neumorphic shadows, and restores a thin `#D9DCE1` hairline on the two inset wells (which would otherwise go borderless-invisible on white). Screen keeps the full soft-UI look.

### Verification
- `npx tsc --noEmit` → 0 errors; `npm run build` → exit 0 (`built in 33.11s`, PWA precache regenerated).
- Report HTML intercepted in-browser via a `Blob` hook after clicking Report (726,153 bytes): zero occurrences of the old palette (`#111827/#6B7280/#E5E7EB/#EFF6FF`), zero `var(--accent-interactive)`, KPI rule confirmed at 16px, `h1` on `var(--rpt-primary)`, `@media print` present, `aspect-ratio:3/2` retained.
- Source grep: report CSS now carries no raw hex outside the self-contained `:root` mirror (plus `#fff` surfaces and the white-background print/table accents) — intentional, because the exported file is standalone.

---

## 📅 2026-09-23 — Phase 15: Fixed-Aspect Chart Frame (4:3) & Centered Three-Column Layout

### Overview
Replaced the fluid plot frame with a fixed 4:3 aspect ratio (1.3333 : 1, width > height) so the plot shape no longer drifts with the window size. Measured first: the old frame ranged from 0.74:1 (phone) to 1.34:1 (1920×1080), i.e. the same fit line appeared shallower or steeper depending on the monitor. A square (1:1) frame and a golden-ratio (1.618) frame were each implemented and reviewed visually before landing on 4:3, which kept the classic presentation proportion while preserving the vertical room the probability grid needs.

### Changes
- **Ratio SSOT**: `index.css` gains `--chart-aspect: 1.3333` (4:3, width > height) as a bare number for the desktop layout plus `--chart-chrome-v: 200px` / `--chart-pad: 14px`, and the token is overridden to `0.8` (portrait 4:5) inside `@media (max-width: 1023px)` — a 4:3 landscape frame would only be ~287px tall on a 390px-wide phone.
- **Containment without JS**: new utilities `.chart-host { container-type: size }` + `.chart-frame { aspect-ratio: var(--chart-aspect); width: min(100%, calc(100cqh * var(--chart-aspect))); max-height: 100% }`. Keeping the token numeric lets it be multiplied by `100cqh`, so the frame always takes the largest width that still fits the host (container width, otherwise host height × ratio). No ResizeObserver, measurement effect or pixel math.
- **`WeibullChart.tsx`**: plot host marked `chart-host`; Plotly wrapped in `.chart-frame` at `100% × 100%`; removed the now-redundant `maxHeight: 'calc(100vh - 170px)'` — measurement proved the surrounding chrome is 200px tall, so that cap could never bind.
- **Centered three-column layout**: the chart column used to be `flex-1`, so it swallowed every free pixel and pinned both side panels to the viewport edges — at 2560×1440 the column was 1830px wide while the fixed-ratio frame only needed 1653px, leaving ~88px of dead space *inside* the column with the panels marooned at the edges. `main` is now `.chart-column` (`flex: 0 1 calc((100vh - var(--chart-chrome-v)) * var(--chart-aspect) + var(--chart-pad))`, desktop-only) and the workspace row gained `lg:justify-center`: growth 0 turns the surplus into whitespace at the outer edges and pulls the panels inward; shrink 1 leaves narrow viewports behaving exactly as before.
- **Overlays re-homed** inside `.chart-frame`: the draggable labels (their coordinates come from `xaxis._offset + xaxis.d2p(...)`, i.e. graph-div-relative) and the group legend (so it hugs the plot instead of floating in the new vertical gutter). This also removes the previous systematic 7px offset caused by the host's `p-2` padding (rem-based: 0.5rem × 14px root = 7px).
- **Report deliberately aligned, not frozen**: report CSS carries its own `--rpt-*` token mirror of the in-app palette/soft-UI (Phase 16 below), keeps `aspect-ratio: 3/2` cells with 1200×800 PNG fallbacks so the 2×2 chart grid plus the "04 Key Parameters" tile still fits a single A4 page, and flattens the neumorphic shadows to hairlines under `@media print`. A comment marks the 3:2-vs-4:3 difference as intentional.
- **KPI type retune (review follow-up)**: the Insights metric-tile values were the sole user of the 21px `fs-hero` step, which made them disproportionate next to the rest of the page (labels 10px, sub-text 12px, tabular numbers 16px). They now use `fs-title` 16px with emphasis carried by the `font-black` weight instead of size. `--fs-hero` and `@utility fs-hero` were removed from the scale — it is now micro 10 / small 12 / body 13.5 / title 16, and every number in the panel lands on the same 16px step.
- **App-shell alignment (review follow-up)**: the header row and footer used to stay full-bleed while the workspace panels moved inward, leaving the top-right controls floating 81px off the panel edge at 2560×1440. Header background stays full-bleed, but its content row (and the footer) are now `.shell-inner` — `max-width: 20rem + 450px + (100vh − chrome) × aspect + pad + 2rem`, desktop-only, `margin-inline: auto` — restating the workspace content width (14px-root left `w-80` + 450px right + chart-column basis + the rows' own 2rem of `px-4`). Below the threshold the cap exceeds the viewport, so the rows stay full-bleed exactly like the workspace.

### Verification
- `npm run build` → exit 0.
- Playwright measurement of the rendered frame (`.js-plotly-plot`):

| Viewport | Plot W×H | Ratio |
| --- | --- | --- |
| 1920×1080 | 1173×879 | 1.333 |
| 1600×1000 | 856×642 | 1.333 |
| 1440×900 | 696×522 | 1.333 |
| 1366×768 | 622×467 | 1.333 |
| 1280×800 | 536×402 | 1.333 |
| 390×844 (phone) | 383×479 | 0.800 |

- Column-centering behaviour (left panel x / centre column / right panel x / outer whitespace):

| Viewport | Left panel | Centre column | Right panel | Frame | Outer L / R |
| --- | --- | --- | --- | --- | --- |
| 2560×1440 | 280 @81 | 1667 @361 | 450 @2029 | 1653×1239 | 81 / 81 |
| 1920×1080 | 280 @1 | 1187 @281 | 450 @1469 | 1173×879 | 1 / 1 |
| 1600×1000 | 280 @0 | 870 @280 | 450 @1150 | 856×642 | 0 / 0 |
| 1024×768 | 280 @0 | 294 @280 | 450 @574 | 280×210 | 0 / 0 |
| 390×844 (phone) | stacked | 390 | stacked | 383×479 | 0 / 0 |

- `document.documentElement.scrollWidth` equals the viewport width at every size (the centering introduces no overflow), and the panel group is symmetric around the plot.
- Inner plotting grid (frame minus the fixed Plotly margins `l 64 / r 28 / t 44 / b 56`) lands between ≈1.39:1 (1920×1080) and ≈1.47:1 (1280×800) — ≈1.43:1 typical; the report's cells stay at ≈1.75:1 (3:2 minus its wider `84/48/60/72` margins), so the exported grid is a little wider than the on-screen one.
- Reliability tab verified after the re-homing: the label renders exactly on its computed base (`delta = [0, 0]`), dragging still works (`clientX` deltas are unaffected by the extra nesting), and screenshots at 1600×1000 / 390×844 confirm the legend sits in the frame's top margin band rather than in the surrounding gutter.
- Shell alignment (Playwright, `.shell-inner` vs panel edges): 2560×1440 → shell L/R 67/67 = panels 81/81 − 14px `px-4` (content edges exactly inside the panel edges); 1920×1080 → full-bleed (0/0) matching the workspace; no horizontal overflow (`scrollWidth − vw = 0`) at 2560/1920/390. A 2560 screenshot confirms the header controls sit within the panel bounds and the KPI values render at the new 16px size.

---

## 📅 2026-09-23 — Phase 14: Inset Focus Soft-UI, Unified Type Scale & Heavier Neutral Palette

### Overview
Rebuilt the interface around the "Inset Focus" soft-UI language (pressed/inset surfaces for inputs and tabs, raised surfaces for cards and actions), replaced ad-hoc pixel font sizes with a single role-based type scale, reduced border radii to a professional range, and returned the palette to heavy black-gray neutrals with the navy primary.

### Changes
- **Type scale SSOT**: `index.css` now defines `--fs-micro 10 / --fs-small 12 / --fs-body 13.5 / --fs-title 16 / --fs-hero 21` with matching `@utility fs-*` classes (variant-aware, e.g. `sm:fs-title`). Every raw `text-xs` / `text-sm` / `text-[9-13px]` / `text-lg` / `text-2xl` was removed from `App.tsx`, `ResultsPanel.tsx`, `TheoreticalGuide.tsx`, `PwaPrompt.tsx`, `WeibullChart.tsx`.
- **Chart typography**: `FS` constant re-mapped onto the same scale (base 13.5 / tick 12 / axis 13.5 / annotation 16 / label 12 / stat 12) so chart and chrome share one hierarchy.
- **Radius scale**: `@theme` radius tokens compacted (`xl 12→10`, `2xl 16→12`, `3xl 24→14`), and all pill-shaped buttons/toggles/chips converted from `rounded-full` to `rounded-lg/xl`; `rounded-full` now only survives on true circles (status dots, spinners, avatar-style badges).
- **Palette**: neutral heavy gray substrate `#E3E5E9` with near-black ink `#1E222B` / muted `#59616E`, navy primary `#1E3A5F` (hover `#2C4A6E`) and `#3B82F6` interactive accent; shadows retinted to neutral `rgba(133,140,152,·)` for more depth.
- **Soft-UI surfaces**: `--shadow-raised / -sm`, `--shadow-inset / -sm / -focus`, `--shadow-accent`, `--shadow-float` plus `.soft-raised`, `.soft-inset`, `.soft-btn`, `.soft-accent-btn` utilities; hairline borders removed app-wide (inputs are inset wells, cards/actions are raised).
- **Chart chrome**: grid/axis colors neutralized (`rgba(110,118,132,0.25)` grid, `#9BA3AF` axis, `#59616E` labels), formula-box and draggable-label backdrops matched to the new substrate.

### Verification
- `npm run build` → exit 0 (vite + PWA precache regenerated).
- Grep: zero residual raw text-size utilities in `src/` (report template CSS intentionally untouched); `rounded-full` only on circular elements.
- Visual check (Playwright, 1600×1000 and 430×932): Insights / Data / Guide tabs, mobile dock, chart toolbar and modals all render on the unified scale and palette.

---

## 📅 2026-09-06 — Phase 13: Chart Axis Harmony & 8D-Creator Color System

### Overview
Improved probability-plot readability (anchored Y ticks, frame-safe fit line, balanced point/line weights, engineering X-axis ticks), adopted the 8D-Creator interface color logic (token bridge with navy primary), evaluated and rolled back a mono-color print palette after visual review, and ran a second hygiene pass.

### Changes
- **Chart harmony**: Y-axis tick anchors restored below 10% (0.5/1/2/5); fit-line extension clamped to F ∈ [2%, 98%] in `weibullMath.ts` (cosmetic only — β/η/MTTF/R² untouched); data points 8→10px, fit line 2→2.25px; report markers 11→12px.
- **X-axis engineering ticks**: log-axis raw mantissa labels (2,3,4… meaning 200,300,400) replaced with explicit real values 50/100/200/300/400/500/1000 in both interactive chart and HTML report.
- **8D-Creator color system**: `index.css` now carries a `--brand-*` SSOT constant layer bridged to runtime tokens (`--accent` → navy `#1E3A5F` light mode, `--accent-interactive` → blue `#3B82F6` for interactive elements, `--accent-hover`, `--warning`); all hardcoded indigo/blue classes removed across `App.tsx`, `ResultsPanel.tsx`, `PwaPrompt.tsx`, `WeibullChart.tsx` report CSS.
- **mono-color evaluation & rollback**: applied a two-ink print palette (Cobalt/Terracotta on Cool-Gray substrate) per the mono-color skill; rolled back after review — the 8D-Creator look was kept. No mono-color tokens remain (verified by grep).
- **Hygiene pass 2**: removed dead CSS (`bounceSoft` keyframes/class, `pb-safe`) and 14 dead locale keys (both en + zh, verified unreferenced including dynamic-leaf checks); locale SSOT now 51 keys, 0 unused.

### Verification
- `npm run build` → exit 0; `npx tsc --noEmit` → 0 errors.
- Grep: zero residual mono-color hex values; zero unused locale keys; dead CSS classes absent.
- X-tick fix and chart-harmony values verified present after rollback (surgical, zero feature regression).


---

## 📅 2026-09-05 — Phase 12: Typography System, Report Layout Redesign & Codebase Hygiene

### Overview
Established a single-source typography scale (FS constant) for the interactive chart, redesigned the HTML report layout from a dense 3-up chart grid to a 2×2 grid with a Key Parameters tile, and performed a full codebase hygiene pass (zero-regression policy).

### Changes
- **Typography SSOT**: Added `FS` scale constant in `WeibullChart.tsx` (base 13 / tick 11.5 / axis 13.5 / annotation 20 / label 13 / stat 11.5). All chart fonts now reference it; removed conflicting JSX margin override and dead `StatRow` component.
- **Report Layout Redesign**: Chart grid changed 3-up → 2×2 (each chart ~600px, matching the 2× PNG capture 1:1); third chart paired with a new "04 Key Parameters" tile (β/η/MTTF/R²/R(MTTF)/B₁₀ per group, color-coded); removed duplicate metrics from Summary boxes; numbered captions (01–04); print-safe `break-inside:avoid`.
- **Report Engineering**: CDN pinned to `plotly-3.3.1.min.js` (async); capture upgraded to 1200×800 @2×; all plotly `font.weight` specs removed (unsupported in plotly.js v3); report fully localized via `lang` (`zh-TW`/`en-US` date, headers, table columns, failure modes).
- **Information Density**: Interactive footer stat strip (β/η/MTTF/R²/N per visible group); probability-plot hover now shows Median Rank % + fitted F(t)%; report summary includes sample context line and B₁₀/R(MTTF).
- **Codebase Hygiene (this phase)**: Fixed real 404 — `index.html` icons now use `%BASE_URL%` (dist rewrite verified); added `src/vite-env.d.ts` (`vite-plugin-pwa/client` types); imported `GroupDataset` into `ResultsPanel.tsx` (pre-existing tsc error); removed contradictory zero-usage `@` alias (vite.config.ts + tsconfig.json); normalized `WeibullChart.tsx` line endings to CRLF; i18n hole closed (point-statistics modal now localized).
- **Tooling note**: Verification baseline is `npm run build` (vite only) + `npx tsc --noEmit`; both exit 0 after this phase.

### Verification
- `npm run build` → exit 0; `npx tsc --noEmit` → 0 errors (baseline was 3).
- Icon 404 fixed: `dist/index.html` carries `/Weibull-Analyst/` prefix on favicon & apple-touch-icon.
- Known asset caveat: the four `public/*.png` icons are byte-identical 1024×1024 JPEG-data files named .png (PWA manifest declares 192/512). Browsers render them via content sniffing; regeneration deferred to avoid visual regression.


## 📅 2026-08-12 — Phase 11: AI Engine Upgrade & PWA Base URL Path Fix

### Overview
Upgraded AI provider models to the latest API standards (Agnes 2.5-flash & Gemini 3.6-flash). Fixed GitHub Pages subpath 404 image request bug in PWA components using `import.meta.env.BASE_URL`. Performed full MECE codebase audit and documentation alignment.

### Changes
- **Agnes Model Upgrade**: Updated Agnes model identifier from `agnes-2.0-flash` to `agnes-2.5-flash` in `aiService.ts` and dropdown UI in `ResultsPanel.tsx`.
- **Gemini Model Upgrade**: Added `gemini-3.6-flash` to `GeminiModel` union in `types.ts`, set as default in `aiService.ts` and `ResultsPanel.tsx`, and updated model selector options with 3.6 Flash (Latest), 3.5 Flash (Stable), and 2.5 Flash (Legacy).
- **PWA Image Path 404 Fix**: Replaced absolute root image paths (`/pwa-192x192.png`) with Vite base-aware paths (`${import.meta.env.BASE_URL}pwa-192x192.png`) in `PwaPrompt.tsx` to fix 404 errors when deployed on GitHub Pages subpath (`/Weibull-Analyst/`).
- **Documentation & Handover Sync**: Synced `README.md`, `PROJECT_STATUS.md`, `DEVELOPMENT_LOG.md`, and `handover_resume_guide.md` with Phase 11 updates.

---

## 📅 2026-08-12 — Phase 10: Mobile PWA Engine & Touch UX Optimization

### Overview
Upgraded Weibull AI Analyst into a full-featured Progressive Web App (PWA). Configured Workbox runtime caching for offline Plotly CDN charts, built custom PWA installation banner for Android/Chrome & iOS Safari, added Service Worker auto-update toast notifications, and optimized mobile touch UX with 44x44px touch targets and safe-area-inset boundary adaptation.

### Changes
- **Workbox Runtime Caching**: Added `runtimeCaching` rule in `vite.config.ts` for `https://cdn.plot.ly/*` with CacheFirst strategy, ensuring offline HTML report generation and interactive chart rendering without network connection.
- **PWA Manifest & Meta Tags Calibration**: Aligned `theme_color` and `background_color` to `#F9FAFB` in `vite.config.ts`; added comprehensive PWA meta tags (`apple-mobile-web-app-capable`, `mobile-web-app-capable`, `viewport-fit=cover`) in `index.html`.
- **PWA Prompt & SW Toast Component (`PwaPrompt.tsx`)**: Created `PwaPrompt.tsx` supporting Chrome `beforeinstallprompt` event, iOS Safari "Add to Home Screen" step-by-step modal guide, and Service Worker version update toast notifications. Repositioned install prompt to `top-16` to avoid bottom button overlaps.
- **Offline Network Indicator**: Integrated `navigator.onLine` state detection in `App.tsx` header with real-time offline status badge ("離線模式 Offline").
- **Mobile Touch UX & Layout Calibration**: Added `pb-safe`, `mb-safe`, and safe-area-inset CSS variables in `index.css`. Upgraded mobile bottom tab switcher and action buttons to meet >=44x44px touch target guidelines.
- **Chart Aspect Ratio & Button Obscuration Fixes**: Refactored `WeibullChart.tsx` toolbar into responsive wrap layout; restricted plot max-height (`max-h-[calc(100vh-170px)]`) to prevent vertical stretch; added bottom padding (`pb-28 lg:pb-6`) in `ResultsPanel.tsx` so all bottom actions remain 100% visible.
- **Build Verification**: Verified `npm run build` passes cleanly with Workbox service worker (`dist/sw.js`) and manifest generated.

---

## 📅 2026-07-28 — Phase 9: Multi-Group Calculation Engine, HTML Report Fix & Typography Polish

### Overview
Fixed multi-group data calculation empty state bug, refactored HTML report generator for N-dataset dynamic rendering, refined top-right formula box typography, created handover restoration baseline, and synced all development documentation.

### Changes
- **Multi-Group Data Calculation Fix**: Replaced legacy `if (!result1)` checks with `validGroups.length === 0` in `ResultsPanel.tsx` and `WeibullChart.tsx`, resolving empty-state blockage when operating in Multi-Group mode with 3 or more datasets.
- **Dynamic HTML Report Generator**: Refactored `generateHTMLReport` in `WeibullChart.tsx` to eliminate hardcoded `r1` / `r2` references that caused `TypeError` runtime crashes. Report now dynamically renders Metrics, Summary, Raw Data tables, and Plotly CDN charts for N datasets.
- **Dynamic Data Points Table**: Updated `ResultsPanel.tsx` Data tab to dynamically render table columns and failure/suspension toggle buttons for all active datasets.
- **Chart Typography Refinement**: Reduced formula annotation box font size to 10.5px–11px with `font-weight: 600` on dataset labels and soft border styling; adjusted overlay badges (`R=0.95`, `R(η)=e⁻¹`) for clean visual harmony.
- **Handover Baseline & Doc Sync**: Created `handover_resume_guide.md` as project restoration checkpoint; updated `DEVELOPMENT_LOG.md` and `PROJECT_STATUS.md`.
- **Build Verification**: Verified `npm run build` passes with zero errors and clean output.

---

## 📅 2026-07-17 — Phase 8: Report Chart UI Overhaul & Codebase Cleanup

### Overview
Interactive CDN charts for all three report charts, layout refinements, offline fallback fix, axis font consistency, and comprehensive dead code removal.

### Changes
- **All report charts use Plotly CDN**: Probability, Reliability, and PDF now all render interactively from `cdn.plot.ly/plotly-latest.min.js` with draggable overlay labels on Reliability chart
- **Offline fallback**: `showFallback()` helper hides empty `.plot` div and shows PNG fallback when CDN fails (previously the absolutely-positioned plot div covered the fallback)
- **Axis font consistency**: Fixed y-axis title losing `font.size` due to `layout.yaxis.title = { text }` overwrite; both axes now have identical font config
- **Label clipping fix**: Removed `overflow:hidden` from `.chart-wrap`, applied to `.chart-wrap .plot` instead, so draggable labels and annotations are visible
- **Report layout rearrangement**: Left column (Metrics + Summary stacked) | Right column (Raw Data), AI Analysis full-width below
- **Dead code removal**: Removed unused `getFMShort()` function; simplified `RankMethod` enum (removed dead `MEAN` branch, inlined MEDIAN calculation)
- **Dependency fix**: Moved `@tailwindcss/vite` from `dependencies` to `devDependencies`
- **Theme color fix**: `index.html` meta `theme-color` changed from `#0F172A` (dark) to `#F9FAFB` (light)
- **Docs sync**: README.md, DEVELOPMENT_LOG.md, PROJECT_STATUS.md updated

---

## 📅 2026-07-17 — Phase 7: Final Codebase Refactor & Dark Mode Purge

### Overview
Complete removal of all dark mode remnants, dead code audit, garbled text fix, MECE cleanup, git baseline.

### Changes
- **Purged dark mode**: Removed `Theme` type, all `dark:` Tailwind classes across ResultsPanel.tsx and TheoreticalGuide.tsx; strict light-only theme
- **Removed dead code**: `generatePDFPoints()` unused export from weibullMath.ts
- **Fixed garbled Chinese**: Restored `App.tsx` lines 136/140 corrupted Chinese strings to `'A 組數據 (Group A)'`, `'B 組數據 (Group B)'`, `'失效數據 (Failure Data)'`
- **Cleaned artifacts**: Removed `.vite/` auto-generated cache directory, added to `.gitignore`
- **Documentation sync**: Updated DEVELOPMENT_LOG.md and PROJECT_STATUS.md to reflect current feature set
- **Build verification**: Confirmed `npm run build` passes with zero errors

---

## 📅 2026-07-16 — Phase 6: Codebase Cleanup & Doc Sync

### Overview
Full project audit: identify and remove dead code, unused dependencies, obsolete config; rewrite all docs to match current feature state; MECE reorganization; create version baseline.

### Changes
- **Removed dead files**: `.env.local`, `metadata.json`, `jules.yml`, `REFACTORING_SUMMARY.md`, `PROJECT_STRUCTURE.md`
- **Cleaned dependencies**: Removed `autoprefixer` + `postcss` (unused with Tailwind v4)
- **Tuned config**: Removed `experimentalDecorators` from tsconfig.json
- **Normalized whitespace**: Removed excess blank lines in App.tsx
- **Rewrote docs**: `README.md`, `PROJECT_STATUS.md`, `DEVELOPMENT_LOG.md` synced to latest features
- **Committed baseline**: `git commit` + `git push`

---

## 📅 2026-07-16 — Phase 5: OpenAI Model Selector + Claude Provider

### Overview
Added model selection for OpenAI and Claude, matching the existing Gemini pattern.

### Changes
- **types.ts** — Added `OpenAIModel` (`gpt-4o-mini`) and `ClaudeModel` (`claude-sonnet-4-6`, `claude-haiku-4-5`); extended `AIProvider` with `'CLAUDE'`
- **aiService.ts** — Added Claude branch using `api.anthropic.com/v1/messages` Messages API; `analyzeWithAI` accepts `openaiModel` and `claudeModel` params
- **ResultsPanel.tsx** — Model selectors for OpenAI and Claude; Claude API key management; localStorage persistence for model preferences

---

## 📅 2026-07-15 — Phase 4: UI/UX Overhaul & Report Polish

### Overview
Applied SkillsBuilder Color Master Palette, optimized report layout, fixed Gemini API changes.

### Changes
- **CSS variables**: `--bg-app`, `--bg-surface`, `--bg-sidebar`, `--text-primary`, `--text-secondary`, `--border`, `--accent` across App.tsx, ResultsPanel, WeibullChart, index.css
- **Report layout**: Dense horizontal, 3-column charts, min font 13px, Metrics + Summary side by side, AI + Data side by side
- **Report footer**: "本報告由凱益品管部產出 This Report is Generated by Mouldex QC Department"
- **AI text colorization**: Chinese in `#1D4ED8` blue, English in `#374151` dark gray
- **Fixed Gemini v1.39.0 API**: `getGenerativeModel` → `ai.models.generateContent({ model, contents, config })`
- **Fixed model name**: `gemini-1.5-flash` → `gemini-2.5-flash`
- **Added `GeminiModel` type**: `gemini-2.5-flash` | `gemini-3.5-flash`
- **Gemini Model selector**: Dropdown in AI Settings modal, persisted in localStorage

---

## 📅 2026-04-10 — Phase 3: PWA Integration & Mobile Optimization

### Overview
Added PWA support with Service Worker auto-update, Web App Manifest, icons, and mobile viewport optimization.

### Changes
- Installed `vite-plugin-pwa` with `autoUpdate` registration
- Manifest with theme `#0F172A`, display `standalone`
- PWA icons in `public/` (192, 512, maskable, apple-touch)
- Service Worker registration in `src/index.tsx` via `virtual:pwa-register`
- SEO meta tags (theme-color, description, apple-mobile-web-app)

---

## 📅 2026-01-31 — Phase 2: Deployment Automation & Doc Refactor

### Changes
- GitHub Actions `deploy.yml` (checkout → npm ci → build → upload → deploy)
- README rewrite with tech stack, setup, auto-deploy docs
- PROJECT_STATUS.md structured into 5 MECE modules
- DEVELOPMENT_LOG.md timeline + decision records

---

## 📅 2026-01-31 — Phase 1: Fixes & Refactoring

### Changes
- Standardized structure: moved all source to `src/`
- Upgraded to Tailwind CSS v4 with Vite plugin
- Cleaned `index.html`: removed CDN links, unified Vite dependency management
- AI service refactor: `geminiService` → `aiService`, added OpenAI support
- API Key input via UI + localStorage
- Dark/light theme toggle fix (`@custom-variant dark`)

---

## Architecture Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Build tool | Vite 6 | Fast HMR, native ESM |
| Styling | Tailwind CSS v4 | Atomic CSS, official Vite plugin |
| Charts | plotly.js-dist-min v3 | Probability axis transformation support |
| AI SDK | `@google/genai` | Official Google SDK (v1.39+) |
| State | React hooks + localStorage | Simple, no external state lib needed |
| Deployment | GitHub Actions → Pages | Zero-infrastructure CI/CD |

## Directory Structure (MECE)

```
src/
  components/     UI components (single responsibility)
    WeibullChart.tsx      Chart rendering, report generation
    ResultsPanel.tsx      Metrics, AI analysis, settings modal
    TheoreticalGuide.tsx  Weibull theory reference
  services/
    weibullMath.ts        Weibull calculation engine
    aiService.ts          AI provider service (Gemini/OpenAI/Agnes/Claude)
  utils/
    locales.ts            Bilingual translation (zh/en)
  types.ts                All TypeScript type definitions
  App.tsx                 Main layout and state orchestration
  index.tsx               Entry point + PWA registration
  index.css               Global styles + CSS variables + animations
```

---

*This log follows the Development Verification SOP (Standard Operating Procedure) and MECE principles.*
