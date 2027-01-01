/* ==========================================================================
   КАМЕРТОН — ИНТЕРФЕЙС, СОСТОЯНИЕ И СОБЫТИЯ (js/ui.js)
   Управление вкладками, дашбордом, «Рентгеном», шторкой и модалками.
   ========================================================================== */
(function (K) {
  'use strict';

  const { MODES, POV_MODES, PROVIDER_MODELS, DEFAULT_PRESETS, DEMO_TEXT, CATEGORIES, PROFANITY_MODES } = K.Dict;
  const { escapeHtml, decodeTextAuto, parseFb2Xml, extractDocxText } = K.Utils;
  const { analyzeText } = K.Engine;

  /* ==========================================================================
     6. APP STATE & MULTI-PROVIDER AI CLIENT (GEMINI / DEEPSEEK / OPENROUTER)
     ========================================================================== */
  const K_PRESETS = 'kamerton_presets_v2';
  const K_ACTIVE_PRESET = 'kamerton_active_preset_v2';
  const K_SHOW_PERSONAL = 'kamerton_show_personal_v2';
  const K_MODE = 'kamerton_mode_v2';
  const K_OPTS = 'kamerton_opts_v2';
  const K_THEME = 'kamerton_theme_v2';
  const K_DRAFT = 'kamerton_draft_v2';
  const K_API = 'kamerton_api_v2';
  const K_READER = 'kamerton_reader_v2';

  const state = {
    modeId: 'prose',
    presets: [],
    activePresetId: 'none',
    showPersonalPresets: true,
    opts: { pov: '3rd', profanityMode: 'star', profanityStar: true, yoStrict: true, editDepth: 'standard' },
    api: {
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      key: '',
      style: '',
      voiceSample: '',
      keys: { gemini: '', deepseek: '', openrouter: '' },
      models: { gemini: 'gemini-3.5-flash-lite', deepseek: 'deepseek-chat', openrouter: 'deepseek/deepseek-chat' }
    },
    undoStack: [],
    reader: { fontSize: 16.5, align: 'left', theme: 'dark' },
    session: null,
    text: '',
    analysis: null,
    activeTab: 'editor',
    activeCategories: new Set(Object.keys(CATEGORIES)),
    activeSeverity: 'all',
    selectedIssueId: null,
    ignoredKeys: new Set(),
    groupIssues: false,
    xrayLayer: 'all',
    deepAiIssues: [],
    deepAiVerdict: null,
    spellingIssues: [],
    spellingVerdict: null,
    aiAbort: null,
    variantAbort: null,
    stressAbort: null,
    lastStressLocal: null,
    lastStressLive: null,
    variantCache: new Map(),
    rejectedVariants: new Map(),
    sheetExpanded: false
  };

  const getMode = () => MODES[state.modeId] || MODES.prose;
  const getPreset = () => state.presets.find(p => p.id === state.activePresetId) || state.presets[0];

  async function fetchAiVariants(iss, excludeVariants = [], signal) {
    return K.AI.fetchAiVariants({
      iss,
      analysis: state.analysis,
      mode: getMode(),
      preset: getPreset(),
      opts: state.opts,
      api: state.api,
      excludeVariants,
      depth: state.opts.editDepth || 'standard',
      signal
    });
  }

  async function runDeepAiAudit() {
    if (!state.api.key) { openApiModal(); showToast('Сначала подключите API-ключ'); return; }
    if (!el.sourceText.value.trim()) { showToast('Вставьте текст для анализа'); return; }
    if (!state.analysis) runAnalysis(true);

    const bodyParas = state.analysis.paragraphs.filter(
      p => !p.isEmpty && !p.isSceneBreak && !p.isFooterSep && !p.isFooter && !p.isInlineFootnote && !p.isAuthorNote && !p.isChapterHeader
    );
    if (!bodyParas.length) { showToast('Нет текста для проверки'); return; }

    state.aiAbort = new AbortController();
    el.aiProgress.classList.remove('hidden');
    el.btnAiAudit.disabled = true;
    if (el.btnSpelling) el.btnSpelling.disabled = true;
    if (el.btnFullAi) el.btnFullAi.disabled = true;

    try {
      const { found, summary, sceneAudit, verdictMeta, droppedCount } = await K.AI.runDeepAuditChunks({
        bodyParas,
        mode: getMode(),
        preset: getPreset(),
        opts: state.opts,
        api: state.api,
        signal: state.aiAbort.signal,
        onProgress: (pct, label) => {
          if (label) el.aiProgressText.textContent = label;
          el.aiProgressFill.style.width = `${pct}%`;
        }
      });

      state.deepAiIssues = found;
      state.deepAiVerdict = {
        status: (verdictMeta && verdictMeta.status) || (found.length ? 'warn' : 'ok'),
        label: (verdictMeta && verdictMeta.label) || (found.length ? 'Есть правки' : 'Чисто'),
        errorCount: (verdictMeta && verdictMeta.errorCount) || 0,
        warnCount: (verdictMeta && verdictMeta.warnCount) || 0,
        keptCount: found.length,
        droppedCount: droppedCount || 0,
        model: state.api.model,
        summary,
        sceneAudit: Array.isArray(sceneAudit) ? sceneAudit : []
      };
      state.activeCategories.add('ai_deep');
      runAnalysis(true);
      const dropNote = droppedCount > 0 ? ` · отсеяно фильтром: ${droppedCount}` : '';
      showToast(`ИИ-аудит завершён · замечаний: ${found.length}${dropNote}`);
    } catch (err) {
      if (err.name === 'AbortError') showToast('Аудит остановлен');
      else showToast('Ошибка API: ' + err.message);
    } finally {
      el.aiProgress.classList.add('hidden');
      el.btnAiAudit.disabled = false;
      if (el.btnSpelling) el.btnSpelling.disabled = false;
      if (el.btnFullAi) el.btnFullAi.disabled = false;
      state.aiAbort = null;
    }
  }

  async function runSpellingCheck() {
    if (!state.api.key) { openApiModal(); showToast('Сначала подключите API-ключ'); return; }
    if (!el.sourceText.value.trim()) { showToast('Вставьте текст для проверки'); return; }
    if (!state.analysis) runAnalysis(true);

    const bodyParas = state.analysis.paragraphs.filter(
      p => !p.isEmpty && !p.isSceneBreak && !p.isFooterSep && !p.isFooter && !p.isInlineFootnote && !p.isAuthorNote && !p.isChapterHeader && !p.isMetaLine
    );
    if (!bodyParas.length) { showToast('Нет текста для проверки'); return; }

    state.aiAbort = new AbortController();
    el.aiProgress.classList.remove('hidden');
    el.btnAiAudit.disabled = true;
    if (el.btnSpelling) el.btnSpelling.disabled = true;
    if (el.btnFullAi) el.btnFullAi.disabled = true;

    try {
      const { found, verdictMeta, droppedCount } = await K.AI.runSpellingCheckChunks({
        bodyParas,
        mode: getMode(),
        preset: getPreset(),
        opts: state.opts,
        api: state.api,
        signal: state.aiAbort.signal,
        onProgress: (pct, label) => {
          if (label) el.aiProgressText.textContent = label;
          el.aiProgressFill.style.width = `${pct}%`;
        }
      });

      state.spellingIssues = found;
      state.spellingVerdict = {
        status: (verdictMeta && verdictMeta.status) || (found.length ? 'warn' : 'ok'),
        label: (verdictMeta && verdictMeta.label) || (found.length ? `${found.length} прав.` : 'Без ошибок'),
        byKind: (verdictMeta && verdictMeta.byKind) || { ortho: 0, punct: 0, grammar: 0, tense: 0 },
        keptCount: found.length,
        droppedCount: droppedCount || 0,
        model: state.api.model
      };
      state.activeCategories.add('spelling');
      state.xrayLayer = 'spelling';
      runAnalysis(true);
      const dropNote = droppedCount > 0 ? ` · отсеяно фильтром: ${droppedCount}` : '';
      showToast(`Правописание готово · правок: ${found.length}${dropNote}`);
    } catch (err) {
      if (err.name === 'AbortError') showToast('Проверка правописания остановлена');
      else showToast('Ошибка API: ' + err.message);
    } finally {
      el.aiProgress.classList.add('hidden');
      el.btnAiAudit.disabled = false;
      if (el.btnSpelling) el.btnSpelling.disabled = false;
      if (el.btnFullAi) el.btnFullAi.disabled = false;
      state.aiAbort = null;
    }
  }

  async function runFullAiCheck() {
    if (!state.api.key) { openApiModal(); showToast('Сначала подключите API-ключ'); return; }
    if (!el.sourceText.value.trim()) { showToast('Вставьте текст для проверки'); return; }
    if (!state.analysis) runAnalysis(true);

    const bodyParas = state.analysis.paragraphs.filter(
      p => !p.isEmpty && !p.isSceneBreak && !p.isFooterSep && !p.isFooter && !p.isInlineFootnote && !p.isAuthorNote && !p.isChapterHeader && !p.isMetaLine
    );
    if (!bodyParas.length) { showToast('Нет текста для проверки'); return; }

    state.aiAbort = new AbortController();
    el.aiProgress.classList.remove('hidden');
    el.btnAiAudit.disabled = true;
    if (el.btnSpelling) el.btnSpelling.disabled = true;
    if (el.btnFullAi) el.btnFullAi.disabled = true;

    let spellDone = false;
    try {
      // Шаг 1/2: Правописание
      const sp = await K.AI.runSpellingCheckChunks({
        bodyParas,
        mode: getMode(),
        preset: getPreset(),
        opts: state.opts,
        api: state.api,
        signal: state.aiAbort.signal,
        onProgress: (pct, label) => {
          if (label) el.aiProgressText.textContent = `[1/2] ${label}`;
          el.aiProgressFill.style.width = `${Math.round(pct * 0.5)}%`;
        }
      });
      state.spellingIssues = sp.found;
      state.spellingVerdict = {
        status: (sp.verdictMeta && sp.verdictMeta.status) || (sp.found.length ? 'warn' : 'ok'),
        label: (sp.verdictMeta && sp.verdictMeta.label) || (sp.found.length ? `${sp.found.length} прав.` : 'Без ошибок'),
        byKind: (sp.verdictMeta && sp.verdictMeta.byKind) || { ortho: 0, punct: 0, grammar: 0, tense: 0 },
        keptCount: sp.found.length,
        droppedCount: sp.droppedCount || 0,
        model: state.api.model
      };
      state.activeCategories.add('spelling');
      spellDone = true;
      runAnalysis(true);

      // Шаг 2/2: ИИ-аудит
      const au = await K.AI.runDeepAuditChunks({
        bodyParas,
        mode: getMode(),
        preset: getPreset(),
        opts: state.opts,
        api: state.api,
        signal: state.aiAbort.signal,
        onProgress: (pct, label) => {
          if (label) el.aiProgressText.textContent = `[2/2] ${label}`;
          el.aiProgressFill.style.width = `${50 + Math.round(pct * 0.5)}%`;
        }
      });
      state.deepAiIssues = au.found;
      state.deepAiVerdict = {
        status: (au.verdictMeta && au.verdictMeta.status) || (au.found.length ? 'warn' : 'ok'),
        label: (au.verdictMeta && au.verdictMeta.label) || (au.found.length ? 'Есть правки' : 'Чисто'),
        errorCount: (au.verdictMeta && au.verdictMeta.errorCount) || 0,
        warnCount: (au.verdictMeta && au.verdictMeta.warnCount) || 0,
        keptCount: au.found.length,
        droppedCount: au.droppedCount || 0,
        model: state.api.model,
        summary: au.summary,
        sceneAudit: Array.isArray(au.sceneAudit) ? au.sceneAudit : []
      };
      state.activeCategories.add('ai_deep');
      state.xrayLayer = 'all';
      runAnalysis(true);
      showToast(`Полная проверка готова · правописание: ${sp.found.length}, аудит: ${au.found.length}`);
    } catch (err) {
      if (err.name === 'AbortError') showToast(spellDone ? 'Правописание готово · аудит остановлен' : 'Полная проверка остановлена');
      else showToast((spellDone ? 'Правописание готово · ошибка аудита: ' : 'Ошибка API: ') + err.message);
    } finally {
      el.aiProgress.classList.add('hidden');
      el.btnAiAudit.disabled = false;
      if (el.btnSpelling) el.btnSpelling.disabled = false;
      if (el.btnFullAi) el.btnFullAi.disabled = false;
      state.aiAbort = null;
    }
  }

  /* ==========================================================================
     7. DOM & RENDERERS
     ========================================================================== */
  const $ = (id) => document.getElementById(id);
  const el = {
    btnApiModal: $('btnApiModal'), apiDot: $('apiDot'),
    btnReaderSettings: $('btnReaderSettings'), btnReaderSettingsXray: $('btnReaderSettingsXray'), readerPopover: $('readerPopover'),
    btnFontDec: $('btnFontDec'), btnFontInc: $('btnFontInc'), readerFontLabel: $('readerFontLabel'),
    btnTheme: $('btnTheme'), iconSun: $('iconSun'), iconMoon: $('iconMoon'),
    btnMenu: $('btnMenu'), menuPopover: $('menuPopover'),
    fileInput: $('fileInput'), menuCopy: $('menuCopy'), menuDownload: $('menuDownload'),
    menuPovToggle: $('menuPovToggle'), menuPovLabel: $('menuPovLabel'),
    menuSiteStd: $('menuSiteStd'), menuSiteStdLabel: $('menuSiteStdLabel'),
    menuYoToggle: $('menuYoToggle'), menuYoLabel: $('menuYoLabel'),
    menuPovSub: $('menuPovSub'),
    menuOpenPresets: $('menuOpenPresets'), menuOpenHelp: $('menuOpenHelp'), menuOpenStress: $('menuOpenStress'),
    btnHelpModal: $('btnHelpModal'),
    modeSegmented: $('modeSegmented'),
    btnPovPill: $('btnPovPill'), activePovPillLabel: $('activePovPillLabel'),
    btnPresets: $('btnPresets'), activePresetLabel: $('activePresetLabel'),
    modeHintText: $('modeHintText'), btnInlineHelp: $('btnInlineHelp'),
    tabEditor: $('tabEditor'), tabXray: $('tabXray'),
    btnAnalyze: $('btnAnalyze'), btnSpelling: $('btnSpelling'), btnAiAudit: $('btnAiAudit'), btnFullAi: $('btnFullAi'),
    aiProgress: $('aiProgress'), aiProgressText: $('aiProgressText'), aiProgressFill: $('aiProgressFill'), btnCancelAi: $('btnCancelAi'),
    dashboard: $('dashboard'), verdictRow: $('verdictRow'), metricsStrip: $('metricsStrip'),
    autofixBar: $('autofixBar'), btnAutoFixTech: $('btnAutoFixTech'), autoFixLabel: $('autoFixLabel'), btnUndoFix: $('btnUndoFix'),
    btnSessionReport: $('btnSessionReport'), sessionReportBtnLabel: $('sessionReportBtnLabel'),
    btnCopyTechLog: $('btnCopyTechLog'),
    xrayLayerTabs: $('xrayLayerTabs'), layerCnt1: $('layerCnt1'), layerCntSpell: $('layerCntSpell'), layerCntAi: $('layerCntAi'),
    layerEmptyCta: $('layerEmptyCta'),
    reportModal: $('reportModal'), reportModalBody: $('reportModalBody'),
    btnCloseReport: $('btnCloseReport'), btnCopyReport: $('btnCopyReport'), btnOkReport: $('btnOkReport'),
    categoryPills: $('categoryPills'), severityPills: $('severityPills'),
    viewEditor: $('viewEditor'), viewXray: $('viewXray'),
    sourceText: $('sourceText'), liveCounter: $('liveCounter'), saveState: $('saveState'), chkMonoFont: $('chkMonoFont'), btnExportToolbar: $('btnExportToolbar'),
    btnClearEditor: $('btnClearEditor'), emptyHelper: $('emptyHelper'), btnInsertDemo: $('btnInsertDemo'),
    chapterPaper: $('chapterPaper'),
    desktopIssuePos: $('desktopIssuePos'), desktopIssueBody: $('desktopIssueBody'),
    rhythmAvgLabel: $('rhythmAvgLabel'), rhythmVerdict: $('rhythmVerdict'), rhythmChart: $('rhythmChart'), rhythmPicked: $('rhythmPicked'),
    footnotesCard: $('footnotesCard'), footnoteSummary: $('footnoteSummary'),
    issueList: $('issueList'), issueListCount: $('issueListCount'), chkGroupIssues: $('chkGroupIssues'),
    sheetBackdrop: $('sheetBackdrop'), bottomSheet: $('bottomSheet'),
    sheetIssuePos: $('sheetIssuePos'), sheetIssueBody: $('sheetIssueBody'),
    btnSheetExpand: $('btnSheetExpand'), btnSheetPrev: $('btnSheetPrev'), btnSheetNext: $('btnSheetNext'), btnSheetClose: $('btnSheetClose'),
    presetsModal: $('presetsModal'), presetGrid: $('presetGrid'), chkShowPersonal: $('chkShowPersonal'),
    presetJsonArea: $('presetJsonArea'), presetJsonErr: $('presetJsonErr'),
    btnClosePresets: $('btnClosePresets'), btnCancelPresets: $('btnCancelPresets'),
    btnSavePreset: $('btnSavePreset'), btnNewPreset: $('btnNewPreset'),
    btnExportPreset: $('btnExportPreset'), importPresetInput: $('importPresetInput'), btnResetPresets: $('btnResetPresets'),
    apiModal: $('apiModal'), apiProviderSelect: $('apiProviderSelect'), apiModelInput: $('apiModelInput'),
    modelSuggestions: $('modelSuggestions'), apiKeyInput: $('apiKeyInput'), apiStyleInput: $('apiStyleInput'), apiVoiceSampleInput: $('apiVoiceSampleInput'),
    apiSavedBadges: $('apiSavedBadges'), apiTestStatus: $('apiTestStatus'), btnCloseApi: $('btnCloseApi'), btnCancelApi: $('btnCancelApi'),
    btnSaveApi: $('btnSaveApi'), btnTestApi: $('btnTestApi'), btnClearApi: $('btnClearApi'),
    helpModal: $('helpModal'), helpModesList: $('helpModesList'),
    btnCloseHelp: $('btnCloseHelp'), btnOkHelp: $('btnOkHelp'), btnOpenStressFromHelp: $('btnOpenStressFromHelp'), helpModalTitle: $('helpModalTitle'),
    btnDeleteBook: $('btnDeleteBook'), btnApplyRawJson: $('btnApplyRawJson'),
    stressModal: $('stressModal'), btnCloseStress: $('btnCloseStress'), btnOkStress: $('btnOkStress'),
    btnRunStressLocal: $('btnRunStressLocal'), btnRunStressLive: $('btnRunStressLive'), btnCancelStressLive: $('btnCancelStressLive'),
    stressProgress: $('stressProgress'), stressProgressText: $('stressProgressText'), stressProgressFill: $('stressProgressFill'),
    stressResults: $('stressResults'), stressBenchList: $('stressBenchList'), btnCopyStressReport: $('btnCopyStressReport'),
    exportModal: $('exportModal'), btnCloseExport: $('btnCloseExport'), exportFileName: $('exportFileName'),
    confirmModal: $('confirmModal'), confirmModalTitle: $('confirmModalTitle'), confirmModalText: $('confirmModalText'),
    btnCloseConfirm: $('btnCloseConfirm'), btnConfirmCancel: $('btnConfirmCancel'), btnConfirmOk: $('btnConfirmOk'),
    toast: $('toast')
  };

  let toastTimer = null;
  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2600);
  }

  // Режим отладки (?debug=1 в URL или тройной клик по заголовку Справки)
  const K_DEBUG = 'kamerton_debug_v1';
  function detectInitialDebug() {
    try {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get('debug') === '1') { sessionStorage.setItem(K_DEBUG, '1'); return true; }
      if (qs.get('debug') === '0') { sessionStorage.removeItem(K_DEBUG); return false; }
      return sessionStorage.getItem(K_DEBUG) === '1';
    } catch (e) {
      return false;
    }
  }
  state.debugMode = detectInitialDebug();
  function applyDebugVisibility() {
    document.querySelectorAll('[data-debug-only]').forEach(node => {
      node.classList.toggle('hidden', !state.debugMode);
    });
  }

  // Авто-блокировка прокрутки фона при открытии любого модального окна или шторки
  function syncModalScrollLock() {
    const anyOpen = Boolean(document.querySelector('.modal-backdrop.open, .bottom-sheet.open'));
    document.body.classList.toggle('modal-open', anyOpen);
  }
  const modalLockObs = new MutationObserver(syncModalScrollLock);
  document.querySelectorAll('.modal-backdrop, .bottom-sheet').forEach(node => {
    modalLockObs.observe(node, { attributes: true, attributeFilter: ['class'] });
  });

  // Аккуратное встроенное окно подтверждения вместо системного confirm()
  let confirmResolver = null;
  function closeConfirmModal(answer = false) {
    if (el.confirmModal) el.confirmModal.classList.remove('open');
    if (confirmResolver) {
      const fn = confirmResolver;
      confirmResolver = null;
      fn(Boolean(answer));
    }
  }
  function askConfirm({ title = 'Подтвердите действие', message = '', okLabel = 'Продолжить', danger = false } = {}) {
    if (!el.confirmModal) return Promise.resolve(window.confirm(message));
    if (confirmResolver) closeConfirmModal(false);
    if (el.confirmModalTitle) el.confirmModalTitle.textContent = title;
    if (el.confirmModalText) el.confirmModalText.textContent = message;
    if (el.btnConfirmOk) {
      el.btnConfirmOk.textContent = okLabel;
      el.btnConfirmOk.className = danger ? 'btn btn-sm btn-danger-ghost' : 'btn btn-primary btn-sm';
    }
    el.confirmModal.classList.add('open');
    return new Promise((resolve) => { confirmResolver = resolve; });
  }
  if (el.btnCloseConfirm) el.btnCloseConfirm.addEventListener('click', () => closeConfirmModal(false));
  if (el.btnConfirmCancel) el.btnConfirmCancel.addEventListener('click', () => closeConfirmModal(false));
  if (el.btnConfirmOk) el.btnConfirmOk.addEventListener('click', () => closeConfirmModal(true));
  if (el.confirmModal) el.confirmModal.addEventListener('click', (e) => { if (e.target === el.confirmModal) closeConfirmModal(false); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && el.confirmModal && el.confirmModal.classList.contains('open')) closeConfirmModal(false);
  });

  function syncMenuLabels() {
    const pov = POV_MODES[state.opts.pov] || POV_MODES['3rd'];
    const mode = getMode();
    el.menuPovLabel.textContent = pov.menuLabel;
    if (el.menuPovSub) el.menuPovSub.textContent = pov.desc;
    if (el.activePovPillLabel) el.activePovPillLabel.textContent = pov.shortLabel;
    if (el.btnPovPill) el.btnPovPill.title = `${pov.menuLabel} — ${pov.desc} Нажмите, чтобы переключить.`;
    if (el.modeHintText) el.modeHintText.textContent = mode.shortDesc || '';

    el.menuSiteStdLabel.textContent = (PROFANITY_MODES[state.opts.profanityMode] || PROFANITY_MODES.star).label;
    el.menuYoLabel.textContent = `Тотальная Ё-фикация: ${state.opts.yoStrict ? 'Вкл' : 'Выкл'}`;
    el.apiDot.classList.toggle('on', Boolean(state.api.key));
    const p = getPreset();
    const hasBible = Boolean(p.bible_doc && p.bible_doc.trim());
    el.activePresetLabel.textContent = p.id === 'none' ? 'Книга: Стандарт' : `Книга: ${p.name}${hasBible ? ' · Библия' : ''}`;
    el.btnPresets.classList.toggle('active-preset', p.id !== 'none');
  }

  function updateLiveCounter() {
    const txt = el.sourceText.value;
    const words = (txt.match(/[а-яёА-ЯЁa-zA-Z0-9*]+/g) || []).length;
    const paras = txt.split('\n').filter(l => l.trim().length > 0 && !/^(\*{3,}|•(\s*•){2,}|---+)$/.test(l.trim())).length;
    el.liveCounter.textContent = `${words.toLocaleString('ru-RU')} слов · ${txt.length.toLocaleString('ru-RU')} знаков · ${paras} абз.`;
    el.emptyHelper.classList.toggle('hidden', txt.trim().length > 0);
  }

  function getFilteredIssues() {
    if (!state.analysis) return [];
    return state.analysis.issues.filter(i => {
      if (state.xrayLayer === 'layer1' && (i.category === 'spelling' || i.category === 'ai_deep')) return false;
      if (state.xrayLayer === 'spelling' && i.category !== 'spelling') return false;
      if (state.xrayLayer === 'ai_deep' && i.category !== 'ai_deep') return false;
      return state.activeCategories.has(i.category) && (state.activeSeverity === 'all' || i.severity === state.activeSeverity);
    });
  }

  function renderDashboard() {
    if (!state.analysis) { el.dashboard.classList.add('hidden'); return; }
    el.dashboard.classList.remove('hidden');
    const { stats, issues } = state.analysis;
    const rows = stats.diagnosticRows || [];
    const localRisk = stats.aiRisk;
    // Единое окно, но независимые метрики: Слой 1 (кольцо) больше не смешивается со Слоем 2
    const aiRisk = localRisk;
    const liveliness = Math.max(0, 100 - aiRisk);

    const r = 32, circ = 2 * Math.PI * r;
    const offset = circ * (1 - liveliness / 100);
    const activePenRows = rows.filter(row => row.affectsScore && row.penalty > 0);
    const topPenRow = [...activePenRows].sort((a, b) => b.penalty - a.penalty)[0];
    const WARN_TITLES = {
      ai: 'Есть следы ИИ и штампы',
      rhythm: 'Ритм проседает — текст звучит ровно',
      style: 'Заметен канцелярит или калька',
      noise: 'Много словесного мусора и фильтров',
      tautology: 'Много повторов или сбоев фокуса'
    };

    let stCls = 'ok', stLabel = 'Живой текст', strokeCol = 'var(--ok-border)', title = 'Живой, чистый текст';
    if (aiRisk >= 55) {
      stCls = 'err'; stLabel = 'Заметен ИИ'; strokeCol = 'var(--err-border)';
      title = 'Заметен «нейросетевой душок»';
    } else if (aiRisk >= 26) {
      stCls = 'warn'; stLabel = 'Нужна правка'; strokeCol = 'var(--warn-border)';
      title = (topPenRow && WARN_TITLES[topPenRow.id]) || 'Есть стилистические шероховатости';
    } else if (aiRisk > 0) {
      title = 'Звучит как живой автор';
    }
    const penaltySummary = activePenRows.length
      ? `Слой 1 снял ${localRisk} б.: ` + activePenRows.map(row => `${row.label.toLowerCase()} (−${row.penalty})`).join(', ') + '.'
      : 'Слой 1: все показатели стиля и ритма в норме.';

    const autoNamesNote = stats.autoProperNames && stats.autoProperNames.length
      ? ` Авто-защита имён: ${stats.autoProperNames.length}.`
      : '';

    el.verdictRow.innerHTML = `
      <div class="ring-wrap" title="Индекс живости текста (100 — идеально живой текст)">
        <svg viewBox="0 0 78 78">
          <circle class="ring-bg" cx="39" cy="39" r="${r}"></circle>
          <circle class="ring-fg" cx="39" cy="39" r="${r}" stroke="${strokeCol}" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"></circle>
        </svg>
        <div class="ring-center">
          <span class="ring-num">${liveliness}</span>
          <span class="ring-lbl">живость</span>
        </div>
      </div>
      <div class="verdict-body">
        <div class="verdict-title-line">
          <h2 class="verdict-title">${title}</h2>
          <span class="status-chip ${stCls}">${stLabel} · риск ИИ ${aiRisk}%</span>
          <button type="button" class="link-btn js-open-help">Как считаются баллы?</button>
        </div>
        <p class="verdict-desc">
          ${escapeHtml(penaltySummary)}
          <span style="color:var(--text-muted);">${escapeHtml(autoNamesNote)} Нажмите на любую строку таблицы ниже, чтобы отфильтровать находки.</span>
        </p>
        ${state.spellingVerdict ? `
          <div class="verdict-spell-box">
            <strong>Правописание (${escapeHtml(state.spellingVerdict.model || state.api.model)} · ${escapeHtml(state.spellingVerdict.label)}):</strong>
            орфография: ${state.spellingVerdict.byKind.ortho || 0} · запятые: ${state.spellingVerdict.byKind.punct || 0} · грамматика: ${state.spellingVerdict.byKind.grammar || 0} · времена: ${state.spellingVerdict.byKind.tense || 0}.
            ${state.spellingVerdict.droppedCount ? `<span style="color:var(--text-muted);">(фильтр отсеял: ${state.spellingVerdict.droppedCount})</span>` : ''}
          </div>
        ` : ''}
        ${state.deepAiVerdict ? `
          <div class="verdict-ai-box">
            <strong>ИИ-аудит (${escapeHtml(state.deepAiVerdict.model || state.api.model)} · ${escapeHtml(state.deepAiVerdict.label)}):</strong>
            ${escapeHtml(state.deepAiVerdict.summary)}
            <span style="color:var(--text-muted);">(${state.deepAiVerdict.keptCount} зам.${state.deepAiVerdict.droppedCount ? ` · анти-галлюцинация отсеяла: ${state.deepAiVerdict.droppedCount}` : ''})</span>
            ${state.debugMode ? `<button type="button" class="link-btn js-copy-techlog" style="margin-left:8px;">Скопировать техлог ИИ</button>` : ''}
            ${state.deepAiVerdict.sceneAudit && state.deepAiVerdict.sceneAudit.length ? `
              <details class="scene-audit-box">
                <summary>Структурный аудит сцен (${state.deepAiVerdict.sceneAudit.length})</summary>
                <ul class="scene-audit-list">
                  ${state.deepAiVerdict.sceneAudit.map(sn => `<li><b>${escapeHtml(sn.aspect)}${sn.chunk ? ` (ч.${sn.chunk})` : ''}:</b> ${escapeHtml(sn.note)}</li>`).join('')}
                </ul>
              </details>
            ` : ''}
          </div>
        ` : ''}
      </div>
    `;

    const allCatsCount = Object.keys(CATEGORIES).length;
    const isRowFocused = (row) => {
      if (state.activeCategories.size === allCatsCount) return false;
      return row.cats.length === state.activeCategories.size && row.cats.every(c => state.activeCategories.has(c));
    };

    const statusBadge = (row) => {
      if (row.id === 'ai_deep_row' || row.id === 'spelling_row') {
        return `<span class="lab-badge ${row.status}">${escapeHtml(row.badgeLabel || 'Проверено')}</span>`;
      }
      if (!row.affectsScore) {
        if (row.status === 'ok') return `<span class="lab-badge ok">Чисто</span>`;
        return `<span class="lab-badge ${row.status}">Поправить</span>`;
      }
      if (row.penalty === 0) return `<span class="lab-badge ok">Норма</span>`;
      if (row.status === 'minor') return `<span class="lab-badge minor" title="Влияние на индекс: −${row.penalty} б.">Заметки</span>`;
      const lbl = row.status === 'err' ? 'Критично' : 'Выше нормы';
      return `<span class="lab-badge ${row.status}" title="Влияние на индекс: −${row.penalty} б.">${lbl}</span>`;
    };

    const displayRows = [...rows];
    if (state.spellingVerdict) {
      const sv = state.spellingVerdict;
      const sCnt = issues.filter(i => i.category === 'spelling').length;
      const bk = sv.byKind || {};
      const detailParts = [];
      if (bk.ortho) detailParts.push(`орф.: ${bk.ortho}`);
      if (bk.punct) detailParts.push(`зап.: ${bk.punct}`);
      if (bk.grammar) detailParts.push(`грам.: ${bk.grammar}`);
      if (bk.tense) detailParts.push(`врем.: ${bk.tense}`);
      displayRows.push({
        id: 'spelling_row',
        label: `Правописание (${sv.model || state.api.model})`,
        sub: `строгий корректор (Слой 2 · 0 правок стиля${sv.droppedCount ? ` · отсеяно: ${sv.droppedCount}` : ''})`,
        value: sCnt === 0 ? 'Чисто' : `${sCnt} ош.`,
        detail: detailParts.length ? detailParts.join(' · ') : 'ошибок не найдено',
        norm: '0 ошибок',
        status: sCnt === 0 ? 'ok' : (sCnt <= 5 ? 'warn' : 'err'),
        badgeLabel: sCnt === 0 ? 'Чисто' : 'Поправить',
        penalty: 0,
        affectsScore: false,
        cats: ['spelling']
      });
    }
    if (state.deepAiVerdict) {
      const dv = state.deepAiVerdict;
      const dCnt = issues.filter(i => i.category === 'ai_deep').length;
      const filterNote = dv.droppedCount > 0 ? ` · отсеяно: ${dv.droppedCount}` : '';
      displayRows.push({
        id: 'ai_deep_row',
        label: `ИИ-аудит (${dv.model || state.api.model})`,
        sub: `смысловая проверка (Слой 2, независимо от кольца${filterNote})`,
        value: dCnt === 0 ? 'Чисто' : `${dCnt} зам.`,
        detail: dv.errorCount ? `крит.: ${dv.errorCount} · вним.: ${dv.warnCount}` : 'без грубых сбоев',
        norm: '0 крит.',
        status: dv.status || 'ok',
        badgeLabel: dv.label || 'Проверено',
        penalty: 0,
        affectsScore: false,
        cats: ['ai_deep']
      });
    }

    const afCount = stats.autoFixCount || 0;
    const hasUndo = state.undoStack.length > 0;
    const totalSessionFixes = state.session ? (state.session.autoFixed + state.session.manualFixes + state.session.aiFixes) : 0;
    if (el.autofixBar) {
      el.autofixBar.classList.remove('hidden');
      el.btnAutoFixTech.classList.toggle('hidden', afCount === 0);
      if (afCount > 0) el.autoFixLabel.textContent = `Починить типографику и Ё (${afCount})`;
      el.btnUndoFix.classList.toggle('hidden', !hasUndo);
      if (el.sessionReportBtnLabel) {
        el.sessionReportBtnLabel.textContent = totalSessionFixes > 0 ? `Отчёт (+${totalSessionFixes} испр.)` : 'Отчёт по главе';
      }
    }

    el.metricsStrip.className = 'lab-table-wrap';
    el.metricsStrip.innerHTML = `
      <table class="lab-table" aria-label="Сводка диагностики текста">
        <thead>
          <tr>
            <th>Критерий</th>
            <th>Ваш текст</th>
            <th class="col-norm">Норма</th>
            <th class="col-status">Статус</th>
          </tr>
        </thead>
        <tbody>
          ${displayRows.map(row => `
            <tr class="lab-row${row.affectsScore ? '' : ' lab-row-tech'}${row.id === 'ai_deep_row' ? ' lab-row-ai' : ''}${row.id === 'spelling_row' ? ' lab-row-spell' : ''}${isRowFocused(row) ? ' focused' : ''}" data-row-cats="${row.cats.join(',')}">
              <td class="cell-crit">
                <div class="crit-name"><span class="dot ${row.status}"></span>${escapeHtml(row.label)}</div>
                <div class="crit-sub">${escapeHtml(row.sub)}</div>
              </td>
              <td class="cell-val">
                <div class="val-main">${escapeHtml(row.value)}</div>
                <div class="val-sub">${escapeHtml(row.detail)} <span class="norm-inline">· норма ${escapeHtml(row.norm)}</span></div>
              </td>
              <td class="col-norm cell-norm">${escapeHtml(row.norm)}</td>
              <td class="col-status cell-status">${statusBadge(row)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;

    // Обновляем вкладки слоёв в Рентгене
    const l1Count = issues.filter(i => i.category !== 'spelling' && i.category !== 'ai_deep').length;
    const spellCount = issues.filter(i => i.category === 'spelling').length;
    const aiDeepCount = issues.filter(i => i.category === 'ai_deep').length;
    if (el.layerCnt1) el.layerCnt1.textContent = l1Count;
    if (el.layerCntSpell) el.layerCntSpell.textContent = state.spellingVerdict ? spellCount : '—';
    if (el.layerCntAi) el.layerCntAi.textContent = state.deepAiVerdict ? aiDeepCount : '—';
    if (el.xrayLayerTabs) {
      el.xrayLayerTabs.querySelectorAll('[data-layer]').forEach(b => b.classList.toggle('active', b.dataset.layer === state.xrayLayer));
    }
    if (el.layerEmptyCta) {
      if (state.xrayLayer === 'spelling' && !state.spellingVerdict) {
        el.layerEmptyCta.classList.remove('hidden');
        el.layerEmptyCta.innerHTML = `<span><b>Вкладка «Правописание» (Слой 2):</b> находит опечатки, сложные запятые, сбитые падежи и скачки времени без правки авторского стиля.</span><button type="button" class="btn btn-sm btn-spell js-run-spelling-cta">Проверить правописание</button>`;
      } else if (state.xrayLayer === 'ai_deep' && !state.deepAiVerdict) {
        el.layerEmptyCta.classList.remove('hidden');
        el.layerEmptyCta.innerHTML = `<span><b>Вкладка «ИИ-редактор» (Слой 2):</b> глубокий смысловой аудит всей главы (калька, логика, нейро-глянец, точка зрения).</span><button type="button" class="btn btn-sm btn-ai js-run-audit-cta">Запустить ИИ-аудит</button>`;
      } else {
        el.layerEmptyCta.classList.add('hidden');
        el.layerEmptyCta.innerHTML = '';
      }
    }

    el.categoryPills.innerHTML = Object.entries(CATEGORIES).map(([k, m]) => {
      if (state.xrayLayer === 'layer1' && (k === 'spelling' || k === 'ai_deep')) return '';
      if (state.xrayLayer === 'spelling' && k !== 'spelling') return '';
      if (state.xrayLayer === 'ai_deep' && k !== 'ai_deep') return '';
      const cnt = issues.filter(i => i.category === k).length;
      if (cnt === 0 && (k === 'ai_deep' || k === 'spelling' || k === 'glossary')) return '';
      const act = state.activeCategories.has(k) ? 'active' : '';
      const extraCls = k === 'ai_deep' ? ' pill-ai' : k === 'spelling' ? ' pill-spell' : '';
      return `<button class="pill ${act}${extraCls}" data-cat="${k}">${m.label} <span class="cnt">${cnt}</span></button>`;
    }).join('');

    const layerIssues = issues.filter(i => {
      if (state.xrayLayer === 'layer1') return i.category !== 'spelling' && i.category !== 'ai_deep';
      if (state.xrayLayer === 'spelling') return i.category === 'spelling';
      if (state.xrayLayer === 'ai_deep') return i.category === 'ai_deep';
      return true;
    });
    const sevs = [
      { k: 'all', l: 'Все', c: layerIssues.length },
      { k: 'error', l: 'Ошибки', c: layerIssues.filter(i => i.severity === 'error').length, d: 'err' },
      { k: 'warn', l: 'Внимание', c: layerIssues.filter(i => i.severity === 'warn').length, d: 'warn' },
      { k: 'info', l: 'Инфо', c: layerIssues.filter(i => i.severity === 'info').length, d: 'info' }
    ];
    el.severityPills.innerHTML = sevs.map(s => `
      <button class="pill ${state.activeSeverity === s.k ? 'active' : ''}" data-sev="${s.k}">
        ${s.d ? `<span class="dot ${s.d === 'info' ? '' : s.d}" style="${s.d === 'info' ? 'background:var(--info-border);' : ''}"></span>` : ''}${s.l} <span class="cnt">${s.c}</span>
      </button>
    `).join('');
  }

  function renderChapterPaper() {
    if (!state.analysis) return;
    const filtered = getFilteredIssues();
    const byPara = new Map();
    for (const iss of filtered) {
      if (!byPara.has(iss.paraIdx)) byPara.set(iss.paraIdx, []);
      byPara.get(iss.paraIdx).push(iss);
    }

    const parts = [];
    for (const p of state.analysis.paragraphs) {
      if (p.isEmpty) continue;
      if (p.isSceneBreak) { parts.push(`<div class="para-block scene-break">${escapeHtml(p.text.trim())}</div>`); continue; }
      if (p.isFooterSep) { parts.push(`<div class="para-block footer-sep">Сноски и примечания</div>`); continue; }
      if (p.isInlineFootnote || p.isFooter) {
        parts.push(`<div class="para-block meta-block"><div class="meta-tag">Сноска</div><div>${escapeHtml(p.text)}</div></div>`);
        continue;
      }
      if (p.isAuthorNote) {
        parts.push(`<div class="para-block meta-block author-note"><div class="meta-tag">Примечание автора</div><div>${escapeHtml(p.text)}</div></div>`);
        continue;
      }

      const pIss = byPara.get(p.index) || [];
      const badges = pIss.filter(i => i.isParaLevel);
      const inlines = pIss.filter(i => !i.isParaLevel);
      const activeBadge = badges.find(b => b.id === state.selectedIssueId && Array.isArray(b.highlights) && b.highlights.length > 0);

      let html = '', pos = p.start;
      if (activeBadge) {
        // При клике на абзацную плашку («Онканье», «Деепричастия», «Анафора») подсвечиваем ТОЧНЫЕ слова-виновники!
        const hls = [...activeBadge.highlights]
          .filter(h => h.start >= p.start && h.end <= p.end)
          .sort((a, b) => a.start - b.start);
        const cleanHls = [];
        let lEnd = p.start;
        for (const h of hls) {
          if (h.start >= lEnd) { cleanHls.push(h); lEnd = h.end; }
        }
        for (const h of cleanHls) {
          if (h.start > pos) html += escapeHtml(p.text.slice(pos - p.start, h.start - p.start));
          html += `<mark class="hl hl-focus-token" data-issue-id="${activeBadge.id}">${escapeHtml(p.text.slice(h.start - p.start, h.end - p.start))}</mark>`;
          pos = h.end;
        }
        if (pos < p.end) html += escapeHtml(p.text.slice(pos - p.start));
      } else {
        const rank = { error: 0, warn: 1, info: 2 };
        inlines.sort((a, b) => a.start - b.start || rank[a.severity] - rank[b.severity]);
        const clean = [];
        let lastEnd = p.start;
        for (const iss of inlines) {
          if (iss.start >= lastEnd && iss.end <= p.end) { clean.push(iss); lastEnd = iss.end; }
        }
        for (const iss of clean) {
          if (iss.start > pos) html += escapeHtml(p.text.slice(pos - p.start, iss.start - p.start));
          const sel = iss.id === state.selectedIssueId ? ' selected' : '';
          const cls = iss.category === 'spelling' ? 'hl-spelling' : iss.category === 'ai_deep' ? 'hl-ai_deep' : `hl-${iss.severity}`;
          html += `<mark class="hl ${cls}${sel}" data-issue-id="${iss.id}">${escapeHtml(p.text.slice(iss.start - p.start, iss.end - p.start))}</mark>`;
          pos = iss.end;
        }
        if (pos < p.end) html += escapeHtml(p.text.slice(pos - p.start));
      }

      const bHtml = badges.length
        ? `<div class="para-badges">${badges.map(b => `<span class="para-badge sev-${b.severity}${b.id === state.selectedIssueId ? ' selected' : ''}" data-issue-id="${b.id}">${escapeHtml(b.badge || b.shortTitle)}</span>`).join('')}</div>`
        : '';

      parts.push(`<div class="para-block" data-para-idx="${p.index}">${bHtml}${html}</div>`);
    }

    el.chapterPaper.innerHTML = parts.length ? parts.join('') : '<div class="empty-note" style="text-align:center;padding:36px 0;">Текст пуст.</div>';
  }

  function getSnippet(iss) {
    const p = state.analysis.paragraphs[iss.paraIdx];
    if (!p) return escapeHtml(iss.text);
    if (iss.isParaLevel) return escapeHtml(p.text.slice(0, 105)) + (p.text.length > 105 ? '…' : '');
    const rs = Math.max(0, iss.start - p.start), re = Math.min(p.text.length, iss.end - p.start);
    return `${rs > 26 ? '…' : ''}${escapeHtml(p.text.slice(Math.max(0, rs - 26), rs))}<b>${escapeHtml(p.text.slice(rs, re))}</b>${escapeHtml(p.text.slice(re, Math.min(p.text.length, re + 26)))}${re + 26 < p.text.length ? '…' : ''}`;
  }

  function renderIssueList() {
    const list = getFilteredIssues();
    el.issueListCount.textContent = list.length;
    if (!list.length) { el.issueList.innerHTML = '<div class="empty-note">По выбранным фильтрам чисто.</div>'; return; }

    const dotCol = (i) => i.category === 'spelling' ? 'var(--spell-border)' : i.category === 'ai_deep' ? 'var(--ai-accent)' : i.severity === 'error' ? 'var(--err-border)' : i.severity === 'warn' ? 'var(--warn-border)' : 'var(--info-border)';

    if (state.groupIssues) {
      const groups = new Map();
      for (const iss of list) {
        const gk = `${iss.severity}|${iss.shortTitle}`;
        if (!groups.has(gk)) groups.set(gk, []);
        groups.get(gk).push(iss);
      }
      el.issueList.innerHTML = Array.from(groups.values()).map(arr => {
        const f = arr[0];
        return `
          <div class="issue-row${f.id === state.selectedIssueId ? ' selected' : ''}" data-issue-id="${f.id}">
            <div class="issue-row-top">
              <span style="display:inline-flex;align-items:center;gap:6px;"><span class="dot" style="background:${dotCol(f)};"></span>${escapeHtml(f.shortTitle)}</span>
              <span style="color:var(--text-muted);">${arr.length}×</span>
            </div>
            <div class="issue-row-ctx">${getSnippet(f)}</div>
          </div>`;
      }).join('');
      return;
    }

    el.issueList.innerHTML = list.slice(0, 250).map(iss => `
      <div class="issue-row${iss.id === state.selectedIssueId ? ' selected' : ''}" data-issue-id="${iss.id}">
        <div class="issue-row-top">
          <span style="display:inline-flex;align-items:center;gap:6px;"><span class="dot" style="background:${dotCol(iss)};"></span>${escapeHtml(iss.shortTitle)}</span>
          <span style="color:var(--text-muted);font-weight:400;white-space:nowrap;">абз. ${iss.paraDisplayNum}</span>
        </div>
        <div class="issue-row-ctx">${getSnippet(iss)}</div>
      </div>
    `).join('');
  }

  function buildInspectorHtml(iss) {
    const pObj = state.analysis.paragraphs[iss.paraIdx];
    const defRepl = iss.replace !== undefined ? iss.replace : (!iss.isParaLevel ? iss.text : '');
    const cached = state.variantCache.get(iss.id);
    const isSpell = iss.category === 'spelling';
    const stCls = iss.severity === 'error' ? 'err' : iss.severity === 'warn' ? 'warn' : 'ok';
    const stTxt = isSpell ? (iss.kindLabel || 'Правописание') : iss.category === 'ai_deep' ? 'ИИ-аудит' : iss.severity === 'error' ? 'Ошибка' : iss.severity === 'warn' ? 'Внимание' : 'Инфо';
    const isLongAiChip = iss.category === 'ai_deep' && iss.chips && iss.chips.length === 1 && iss.replace && iss.chips[0] === iss.replace && iss.replace.length > 35;
    const visibleChips = isLongAiChip ? [] : (iss.chips || []);
    const hasChips = !isSpell && (visibleChips.length > 0 || iss.canDelete);

    return `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
        <span class="status-chip ${stCls}">${escapeHtml(stTxt)}</span>
        <span style="font-size:12px;color:var(--text-muted);">${CATEGORIES[iss.category].label}</span>
      </div>
      ${isSpell && iss.replace ? `
        <div class="spell-diff-box">
          <div class="spell-diff-old">${escapeHtml(iss.text)}</div>
          <div class="spell-diff-new">→ ${escapeHtml(iss.replace)}</div>
        </div>
      ` : `<div class="quote-box">${escapeHtml(iss.text)}</div>`}
      <p class="detail-reason">${escapeHtml(iss.reason)}</p>
      ${iss.suggest ? `<div class="detail-hint">${escapeHtml(iss.suggest)}</div>` : ''}

      ${hasChips ? `
        <div class="chips-wrap">
          ${visibleChips.map(ch => `<button class="chip-btn" data-quick-repl="${escapeHtml(ch)}">${escapeHtml(ch)}</button>`).join('')}
          ${iss.canDelete ? `<button class="chip-btn del" data-quick-del="1">Удалить слово</button>` : ''}
        </div>
      ` : ''}

      ${iss.factWarning ? `<div class="fact-warn-badge">⚠ ${escapeHtml(iss.factWarning)}</div>` : ''}

      ${!isSpell ? `<div style="display:flex;flex-direction:column;gap:7px;">
        <div class="depth-row">
          <span class="depth-lbl">Глубина правки${state.api.voiceSample && state.api.voiceSample.trim() ? ' · Под мой голос ✓' : ''}:</span>
          <div class="depth-seg">
            <button type="button" class="depth-btn${(state.opts.editDepth || 'standard') === 'light' ? ' active' : ''}" data-depth="light">Лёгкая</button>
            <button type="button" class="depth-btn${(state.opts.editDepth || 'standard') === 'standard' ? ' active' : ''}" data-depth="standard">Стандарт</button>
            <button type="button" class="depth-btn${(state.opts.editDepth || 'standard') === 'deep' ? ' active' : ''}" data-depth="deep">Глубокая</button>
          </div>
        </div>
        <div class="ai-var-actions">
          <button class="btn btn-ai-outline btn-sm" data-ask-ai="1" style="flex:1;">
            <svg class="ic ic-sm" viewBox="0 0 24 24"><path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z"/></svg>
            ${cached ? 'Ещё варианты (без повторов)' : 'Подобрать живые варианты (ИИ)'}
          </button>
        </div>` : '<div class="hidden">'}
        ${cached ? `
          <div class="ai-var-list">
            ${cached.map((v, idx) => `
              <div class="ai-var-item">
                <button class="ai-var-btn" data-ai-idx="${idx}" title="Нажмите, чтобы применить вариант в текст">
                  <span>${escapeHtml(v.text)}</span>
                  ${v.note ? `<span class="ai-var-note">${v.isFullPara ? '[весь абзац] · ' : ''}${escapeHtml(v.note)}</span>` : ''}
                  ${v.factWarning ? `<span class="fact-warn-badge">⚠ ${escapeHtml(v.factWarning)}</span>` : ''}
                </button>
                <button type="button" class="ai-var-copy" data-copy-var="${idx}" title="Скопировать вариант в буфер">
                  <svg class="ic ic-sm" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                </button>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>

      ${!iss.isParaLevel ? `
        <div class="repl-box-wrap">
          <div class="repl-box-head">
            <span class="repl-box-lbl">Текст замены</span>
            <div class="repl-box-tools">
              <button type="button" class="repl-tool-btn js-copy-repl" title="Скопировать текст замены">
                <svg class="ic ic-sm" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                <span>Копировать</span>
              </button>
              <button type="button" class="repl-tool-btn js-expand-repl" title="Увеличить / уменьшить поле замены">
                <svg class="ic ic-sm" viewBox="0 0 24 24"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
                <span class="js-expand-repl-lbl">Больше</span>
              </button>
            </div>
          </div>
          <textarea class="field-textarea repl-textarea js-repl-in" rows="${defRepl.length > 85 ? 4 : defRepl.length > 38 ? 3 : 2}" placeholder="Своя замена...">${escapeHtml(defRepl)}</textarea>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            <button class="btn btn-primary btn-sm js-apply-next" title="Применить правку и сразу перейти к следующей находке">Применить и →</button>
            <button class="btn btn-sm js-apply">Применить</button>
            <button class="btn btn-sm js-toggle-para">Весь абзац</button>
            <button class="btn btn-ghost btn-sm js-ignore">Игнорировать</button>
          </div>
        </div>
      ` : `
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <button class="btn btn-primary btn-sm js-toggle-para">Редактировать абзац</button>
          <button class="btn btn-ghost btn-sm js-ignore">Игнорировать</button>
        </div>
      `}

      <div class="js-para-box hidden" style="display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px solid var(--border);">
        <textarea class="field-textarea js-para-ta">${escapeHtml(pObj ? pObj.text : '')}</textarea>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
          <div style="display:flex;gap:6px;">
            <button class="btn btn-primary btn-sm js-save-para">Сохранить абзац</button>
            <button class="btn btn-sm js-cancel-para">Отмена</button>
          </div>
          <button type="button" class="btn btn-ghost btn-sm js-expand-ta">Поле больше</button>
        </div>
      </div>
    `;
  }

  function bindInspector(box, iss) {
    const pObj = state.analysis.paragraphs[iss.paraIdx];
    const issSource = iss.category === 'spelling' ? 'spelling' : iss.category === 'ai_deep' ? 'ai' : 'manual';
    box.querySelectorAll('[data-quick-repl]').forEach(b => b.addEventListener('click', () => applyReplacement(iss.start, iss.end, b.dataset.quickRepl, issSource)));
    const del = box.querySelector('[data-quick-del]');
    if (del) del.addEventListener('click', () => {
      const c = el.sourceText.value;
      let s = iss.start, e = iss.end;
      if (c[e] === ' ') e++; else if (s > 0 && c[s - 1] === ' ') s--;
      applyReplacement(s, e, '');
    });
    box.querySelectorAll('[data-depth]').forEach(b => b.addEventListener('click', () => {
      state.opts.editDepth = b.dataset.depth;
      saveOpts();
      renderActiveIssue();
      const lbls = { light: 'Лёгкая', standard: 'Стандарт', deep: 'Глубокая' };
      showToast(`Глубина правки: ${lbls[state.opts.editDepth] || 'Стандарт'}`);
    }));
    const ask = box.querySelector('[data-ask-ai]');
    if (ask) ask.addEventListener('click', async () => {
      if (!state.api.key) { closeBottomSheet(); openApiModal(); showToast('Подключите ключ API для живых вариантов'); return; }
      const prevVars = state.variantCache.get(iss.id) || [];
      const history = state.rejectedVariants.get(iss.id) || [];
      const mergedExclude = [...history];
      for (const pv of prevVars) {
        if (pv && pv.text && !mergedExclude.includes(pv.text)) mergedExclude.push(pv.text);
      }
      if (mergedExclude.length) state.rejectedVariants.set(iss.id, mergedExclude.slice(-8));

      if (state.variantAbort) state.variantAbort.abort();
      const ctrl = new AbortController();
      state.variantAbort = ctrl;
      const targetId = iss.id;
      ask.disabled = true; ask.textContent = prevVars.length ? 'Подбираю новые варианты...' : 'Подбираю варианты...';
      try {
        const vars = await fetchAiVariants(iss, mergedExclude, ctrl.signal);
        if (ctrl.signal.aborted) return;
        state.variantCache.set(targetId, vars);
        if (state.selectedIssueId === targetId) renderActiveIssue();
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        showToast('Ошибка API: ' + err.message);
        ask.disabled = false; ask.textContent = prevVars.length ? 'Ещё варианты (без повторов)' : 'Подобрать живые варианты (ИИ)';
      } finally {
        if (state.variantAbort === ctrl) state.variantAbort = null;
      }
    });
    box.querySelectorAll('[data-ai-idx]').forEach(b => b.addEventListener('click', () => {
      const v = (state.variantCache.get(iss.id) || [])[Number(b.dataset.aiIdx)];
      if (!v) return;
      if (v.isFullPara && pObj) applyReplacement(pObj.start, pObj.end, v.text.replace(/\n+/g, ' '), 'ai');
      else applyReplacement(iss.start, iss.end, v.text, 'ai');
    }));
    box.querySelectorAll('[data-copy-var]').forEach(b => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const v = (state.variantCache.get(iss.id) || [])[Number(b.dataset.copyVar)];
      if (!v || !v.text) return;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(v.text).then(() => showToast('Вариант скопирован')).catch(() => fallbackCopy(v.text));
      } else fallbackCopy(v.text);
    }));
    const expTa = box.querySelector('.js-expand-ta');
    const taEl = box.querySelector('.js-para-ta');
    if (expTa && taEl) {
      expTa.addEventListener('click', () => {
        const isExp = taEl.classList.toggle('expanded-ta');
        expTa.textContent = isExp ? 'Поле меньше' : 'Поле больше';
      });
    }
    const replIn = box.querySelector('.js-repl-in');
    const copyReplBtn = box.querySelector('.js-copy-repl');
    if (copyReplBtn && replIn) {
      copyReplBtn.addEventListener('click', () => {
        const val = replIn.value;
        if (!val) { showToast('Поле замены пусто'); return; }
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(val).then(() => showToast('Замена скопирована')).catch(() => fallbackCopy(val));
        } else fallbackCopy(val);
      });
    }
    const expReplBtn = box.querySelector('.js-expand-repl');
    if (expReplBtn && replIn) {
      expReplBtn.addEventListener('click', () => {
        const isExp = replIn.classList.toggle('expanded-repl');
        const lbl = expReplBtn.querySelector('.js-expand-repl-lbl');
        if (lbl) lbl.textContent = isExp ? 'Меньше' : 'Больше';
      });
    }
    const appNext = box.querySelector('.js-apply-next');
    if (appNext && replIn) appNext.addEventListener('click', () => applyReplacement(iss.start, iss.end, replIn.value.replace(/\n+/g, ' '), issSource, { advanceNext: true }));
    const app = box.querySelector('.js-apply');
    if (app && replIn) app.addEventListener('click', () => applyReplacement(iss.start, iss.end, replIn.value.replace(/\n+/g, ' '), issSource));
    const tp = box.querySelector('.js-toggle-para'), pb = box.querySelector('.js-para-box');
    if (tp && pb) tp.addEventListener('click', () => pb.classList.toggle('hidden'));
    const sp = box.querySelector('.js-save-para');
    if (sp && pObj) sp.addEventListener('click', () => applyReplacement(pObj.start, pObj.end, box.querySelector('.js-para-ta').value.replace(/\n+/g, ' ')));
    const cp = box.querySelector('.js-cancel-para');
    if (cp && pb) cp.addEventListener('click', () => pb.classList.add('hidden'));
    const ig = box.querySelector('.js-ignore');
    if (ig) ig.addEventListener('click', () => { state.ignoredKeys.add(iss.key); if (state.session) state.session.ignored++; state.selectedIssueId = null; closeBottomSheet(); runAnalysis(false); showToast('Находка скрыта'); });
  }

  function renderActiveIssue() {
    if (!state.analysis || !state.selectedIssueId) {
      el.desktopIssuePos.textContent = '';
      el.desktopIssueBody.innerHTML = '<div class="empty-note">Нажмите на любое подчёркнутое слово или метку над абзацем, чтобы увидеть причину, быстрые замены или запросить варианты у ИИ.</div>';
      return;
    }
    const iss = state.analysis.issues.find(i => i.id === state.selectedIssueId);
    if (!iss) { state.selectedIssueId = null; closeBottomSheet(); renderActiveIssue(); return; }
    const pos = `Абзац ${iss.paraDisplayNum}`;
    const html = buildInspectorHtml(iss);
    el.desktopIssuePos.textContent = pos; el.desktopIssueBody.innerHTML = html; bindInspector(el.desktopIssueBody, iss);
    el.sheetIssuePos.textContent = pos; el.sheetIssueBody.innerHTML = html; bindInspector(el.sheetIssueBody, iss);
  }

  function renderRhythmChart() {
    if (!state.analysis) return;
    const { stats } = state.analysis;
    el.rhythmAvgLabel.textContent = `средн. ${stats.avgLen.toFixed(1)} сл.`;
    const mood = stats.sentences < 8 ? 'Недостаточно фраз для оценки волны.'
      : stats.burstiness >= 5.8 ? '<b>Живая волна</b> — естественное чередование длины.'
      : stats.burstiness >= 4.4 ? '<b>Ровный пульс</b> — допустимый, но спокойный ритм.'
      : '<b>Монотонный «забор»</b> — фразы слишком похожей длины.';
    el.rhythmVerdict.innerHTML = `${mood}<div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">Коротких ${stats.shortPct}% · Средних ${stats.medPct}% · Длинных ${stats.longPct}%</div>`;

    const cv = el.rhythmChart;
    const dpr = window.devicePixelRatio || 1;
    const rect = cv.parentElement.getBoundingClientRect();
    const w = Math.max(120, rect.width - 12), h = Math.max(48, rect.height - 12);
    cv.width = w * dpr; cv.height = h * dpr;
    const ctx = cv.getContext('2d');
    ctx.scale(dpr, dpr); ctx.clearRect(0, 0, w, h);
    const meta = stats.sentenceMeta;
    if (!meta.length) return;
    const maxL = Math.max(28, ...meta.map(x => x.wordCount));
    const bw = w / meta.length;
    const cs = getComputedStyle(document.documentElement);
    const cM = cs.getPropertyValue('--accent').trim(), cS = cs.getPropertyValue('--warn-border').trim(), cL = cs.getPropertyValue('--err-border').trim();
    for (let i = 0; i < meta.length; i++) {
      const v = meta[i].wordCount, bh = Math.max(3, (v / maxL) * (h - 6));
      ctx.fillStyle = v <= 4 ? cS : v >= 25 ? cL : cM;
      ctx.fillRect(i * bw, h - bh, Math.max(1.5, bw - 0.8), bh);
    }
  }

  function renderFootnotes() {
    if (!state.analysis) return;
    const fn = state.analysis.footnoteReport;
    if (!fn.bodyNums.length && !fn.definedNums.length) { el.footnotesCard.classList.add('hidden'); return; }
    el.footnotesCard.classList.remove('hidden');
    const rows = [
      `<div>В тексте: <b>${fn.bodyNums.length ? fn.bodyNums.join(', ') : 'нет'}</b> · Расшифровки: <b>${fn.definedNums.length ? fn.definedNums.join(', ') : 'нет'}</b></div>`
    ];
    if (fn.missingDefs.length) rows.push(`<div style="color:var(--err-text);">Нет расшифровки для: ${fn.missingDefs.join(', ')}</div>`);
    if (fn.unusedDefs.length) rows.push(`<div style="color:var(--warn-text);">Не упомянуты в тексте: ${fn.unusedDefs.join(', ')}</div>`);
    if (fn.hasInline) {
      rows.push(`<div style="color:var(--info-text);">Сноски внутри текста распознаны и исключены из проверки стиля.</div>`);
      rows.push(`<div><button id="btnMoveFn" class="btn btn-sm">Собрать все сноски вниз за ---</button></div>`);
    }
    if (!fn.missingDefs.length && !fn.unusedDefs.length) rows.push(`<div style="color:var(--ok-text);">Все сноски парные.</div>`);
    el.footnoteSummary.innerHTML = rows.join('');
    const b = $('btnMoveFn');
    if (b) b.addEventListener('click', moveInlineFootnotes);
  }

  function moveInlineFootnotes() {
    if (!state.analysis) return;
    const collected = state.analysis.paragraphs.filter(p => p.isInlineFootnote);
    if (!collected.length) return;
    const body = state.analysis.paragraphs.filter(p => !p.isInlineFootnote);
    const sep = body.some(p => p.isFooterSep) ? '\n' : '\n\n---\n';
    const out = body.map(p => p.text).join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + sep + collected.map(p => p.text.trim()).join('\n');
    applyReplacement(0, el.sourceText.value.length, out, 'footnotes');
    showToast(`Сносок перенесено вниз: ${collected.length}`);
  }

  /* ==========================================================================
     8. INTERACTIONS, MODALS & PERSISTENCE
     ========================================================================== */
  function saveDraft() {
    try {
      const val = el.sourceText.value;
      if (val.length < 450000) {
        localStorage.setItem(K_DRAFT, val);
        if (el.saveState) {
          el.saveState.classList.remove('warn');
          el.saveState.textContent = val.trim() ? 'Черновик сохранён' : '';
        }
      } else if (el.saveState) {
        el.saveState.classList.add('warn');
        el.saveState.textContent = 'Глава очень большая — сохраняйте через «Скачать»';
      }
    } catch (e) {
      if (el.saveState) {
        el.saveState.classList.add('warn');
        el.saveState.textContent = 'Память браузера заполнена — скачайте текст';
      }
    }
  }
  function saveOpts() {
    try {
      localStorage.setItem(K_MODE, state.modeId);
      localStorage.setItem(K_OPTS, JSON.stringify(state.opts));
      localStorage.setItem(K_ACTIVE_PRESET, state.activePresetId);
      localStorage.setItem(K_SHOW_PERSONAL, state.showPersonalPresets ? '1' : '0');
    } catch (e) {}
  }

  function getContextSignature() {
    return JSON.stringify([state.modeId, state.activePresetId, state.opts.pov, state.opts.profanityMode, state.opts.yoStrict, state.api.provider, state.api.model]);
  }

  function recordChanges(changes, source) {
    if (!state.session || !changes || !changes.edits.length) return;
    const names = { manual: 'Вручную', ai: 'ИИ', spelling: 'Правописание', auto: 'Авточистка', footnotes: 'Сноски' };
    const counter = source === 'auto' ? 'autoFixed' : (source === 'ai' || source === 'spelling') ? 'aiFixes' : 'manualFixes';
    state.undoStack.push({
      text: state.text,
      counter,
      count: changes.edits.length,
      deepAiIssues: state.deepAiIssues.slice(),
      deepAiVerdict: state.deepAiVerdict ? { ...state.deepAiVerdict } : null,
      spellingIssues: state.spellingIssues.slice(),
      spellingVerdict: state.spellingVerdict ? { ...state.spellingVerdict } : null,
      context: getContextSignature()
    });
    if (state.undoStack.length > 20) state.undoStack.shift();
    state.session[counter] += changes.edits.length;
    if (!Array.isArray(state.session.journal)) state.session.journal = [];
    for (const edit of changes.edits) {
      state.session.journal.push({ ...edit, source: names[source] || 'Правка' });
    }
  }

  function commitChanges(changes, source, options = {}) {
    if (!changes || !changes.edits.length) {
      showToast('Текст не изменился');
      return;
    }
    const sy = window.scrollY;
    const advanceNext = Boolean(options.advanceNext);
    const prevStart = typeof options.prevStart === 'number' ? options.prevStart : changes.edits[0].start;
    recordChanges(changes, source);

    // Аккуратно сдвигаем координаты оставшихся ИИ-находок (reanchor), не стирая их
    if (changes.edits.some(e => e.before.includes('\n') || e.after.includes('\n'))) {
      state.deepAiIssues = []; state.deepAiVerdict = null;
      state.spellingIssues = []; state.spellingVerdict = null;
    } else if (K.Manuscript && state.analysis) {
      state.spellingIssues = K.Manuscript.reanchor(state.spellingIssues, state.analysis.paragraphs, changes.edits);
      state.deepAiIssues = K.Manuscript.reanchor(state.deepAiIssues, state.analysis.paragraphs, changes.edits);
      if (state.spellingVerdict) {
        state.spellingVerdict = {
          ...state.spellingVerdict,
          ...K.AI.computeSpellingVerdict(state.spellingIssues),
          keptCount: state.spellingIssues.length
        };
      }
      if (state.deepAiVerdict) {
        state.deepAiVerdict = {
          ...state.deepAiVerdict,
          ...K.AI.computeAuditVerdict(state.deepAiIssues, state.analysis.stats.words),
          keptCount: state.deepAiIssues.length
        };
      }
    }

    el.sourceText.value = changes.text;
    state.text = changes.text;
    state.selectedIssueId = null;
    state.variantCache.clear(); state.rejectedVariants.clear();
    if (!advanceNext) closeBottomSheet();
    saveDraft(); updateLiveCounter(); runAnalysis(false);

    if (advanceNext) {
      const nextList = getFilteredIssues();
      const nextIss = nextList.find(i => i.start >= prevStart) || nextList[0];
      if (nextIss) {
        selectIssue(nextIss.id, true, true);
        showToast('Правка применена · следующая находка →');
      } else {
        closeBottomSheet(true);
        window.scrollTo({ top: sy });
        showToast('Правка применена · все находки в фильтре пройдены!');
      }
      return;
    }

    window.scrollTo({ top: sy });
    showToast(source === 'auto'
      ? `Авточистка: исправлено ${changes.edits.length} (Ё, тире, кавычки, пробелы). Можно отменить.`
      : 'Правка применена');
  }

  function applyReplacement(start, end, repl, source = 'manual', options = {}) {
    if (!state.analysis) return;
    const p = state.analysis.paragraphs.find(x => x.start <= start && x.end >= end);
    const changes = K.Manuscript.changeSet(el.sourceText.value, [{ start, end, replace: repl, paraDisplayNum: p ? p.displayNum : undefined }]);
    commitChanges(changes, source, { ...options, prevStart: start });
  }

  function applyAutoFixTech() {
    if (!state.analysis) return;
    const items = K.Manuscript.typography(state.analysis.issues);
    if (!items.length) { showToast('Нет автоматических правок'); return; }
    const changes = K.Manuscript.changeSet(el.sourceText.value, items, { skipOverlaps: true });
    if (!changes.edits.length) { showToast('Нет автоматических правок'); return; }
    commitChanges(changes, 'auto');
  }

  function undoLastChange() {
    if (!state.undoStack.length) return;
    const sy = window.scrollY;
    const prev = state.undoStack.pop();
    el.sourceText.value = prev.text;
    state.text = prev.text;
    if (state.session) {
      state.session[prev.counter] = Math.max(0, (state.session[prev.counter] || 0) - prev.count);
      if (Array.isArray(state.session.journal)) state.session.journal.splice(-prev.count);
    }
    if (prev.context === getContextSignature()) {
      state.deepAiIssues = prev.deepAiIssues || [];
      state.deepAiVerdict = prev.deepAiVerdict || null;
      state.spellingIssues = prev.spellingIssues || [];
      state.spellingVerdict = prev.spellingVerdict || null;
    } else {
      state.deepAiIssues = []; state.deepAiVerdict = null;
      state.spellingIssues = []; state.spellingVerdict = null;
    }
    state.selectedIssueId = null;
    state.variantCache.clear(); state.rejectedVariants.clear();
    closeBottomSheet();
    saveDraft(); updateLiveCounter(); runAnalysis(false);
    window.scrollTo({ top: sy });
    showToast('Последняя правка отменена');
  }

  function recordTypingDiff(nextText) {
    const oldText = state.text;
    if (nextText === oldText) return;
    let start = 0, end = oldText.length, tail = nextText.length;
    while (start < end && start < tail && oldText[start] === nextText[start]) start++;
    while (end > start && tail > start && oldText[end - 1] === nextText[tail - 1]) { end--; tail--; }
    if (end === start && tail === start) return;

    const beforeStr = oldText.slice(start, end);
    const afterStr = nextText.slice(start, tail);
    const paraMatch = state.analysis && state.analysis.paragraphs
      ? state.analysis.paragraphs.find(x => x.start <= start && x.end >= end)
      : null;
    const changes = K.Manuscript.changeSet(oldText, [{
      start,
      end,
      replace: afterStr,
      paraDisplayNum: paraMatch ? paraMatch.displayNum : undefined
    }]);
    if (state.session) recordChanges(changes, 'manual');

    // Если правка в Редакторе однострочная и локальная — аккуратно сдвигаем координаты Слоя 2 (reanchor)
    const hasNewline = beforeStr.includes('\n') || afterStr.includes('\n');
    const hugeRewrite = oldText.length > 0 && Math.max(beforeStr.length, afterStr.length) > oldText.length * 0.4;
    if (!hasNewline && !hugeRewrite && K.Manuscript && state.analysis) {
      state.spellingIssues = K.Manuscript.reanchor(state.spellingIssues, state.analysis.paragraphs, changes.edits);
      state.deepAiIssues = K.Manuscript.reanchor(state.deepAiIssues, state.analysis.paragraphs, changes.edits);
      if (state.spellingVerdict) {
        state.spellingVerdict = {
          ...state.spellingVerdict,
          ...K.AI.computeSpellingVerdict(state.spellingIssues),
          keptCount: state.spellingIssues.length
        };
      }
      if (state.deepAiVerdict) {
        state.deepAiVerdict = {
          ...state.deepAiVerdict,
          ...K.AI.computeAuditVerdict(state.deepAiIssues, state.analysis.stats.words),
          keptCount: state.deepAiIssues.length
        };
      }
    } else {
      const hadAi = Boolean(state.deepAiVerdict || state.spellingVerdict);
      state.deepAiIssues = []; state.deepAiVerdict = null;
      state.spellingIssues = []; state.spellingVerdict = null;
      if (hadAi) showToast('Абзацы изменены — результаты Слоя 2 сброшены, запустите повторно при необходимости');
    }
  }

  function initSessionIfNeeded(analysis) {
    if (state.session) return;
    const { stats, issues } = analysis;
    state.session = {
      startedAt: new Date(),
      initialWords: stats.words,
      initialLiveliness: Math.max(0, 100 - stats.aiRisk),
      initialTechErrors: stats.techGlossaryErrors || 0,
      initialTotalIssues: typeof stats.layer1IssuesCount === 'number' ? stats.layer1IssuesCount : issues.length,
      journal: [],
      autoFixed: 0,
      manualFixes: 0,
      aiFixes: 0,
      ignored: 0
    };
  }

  function runAnalysis(switchXray = true) {
    const currentVal = el.sourceText.value;
    if (state.analysis && currentVal !== state.text) {
      recordTypingDiff(currentVal);
    }
    state.text = currentVal;
    saveDraft();
    state.analysis = analyzeText(state.text, getMode(), getPreset(), state.opts, state.ignoredKeys, state.deepAiIssues, state.spellingIssues);
    initSessionIfNeeded(state.analysis);
    renderDashboard();
    renderChapterPaper();
    renderIssueList();
    renderActiveIssue();
    renderFootnotes();
    if (switchXray) setTab('xray');
    requestAnimationFrame(renderRhythmChart);
  }

  function setTab(tab) {
    state.activeTab = tab;
    if (tab === 'editor') {
      closeBottomSheet();
      el.tabEditor.classList.add('active'); el.tabXray.classList.remove('active');
      el.viewEditor.classList.remove('hidden'); el.viewXray.classList.add('hidden');
    } else {
      if (!state.analysis || el.sourceText.value !== state.text) runAnalysis(false);
      el.tabXray.classList.add('active'); el.tabEditor.classList.remove('active');
      el.viewXray.classList.remove('hidden'); el.viewEditor.classList.add('hidden');
      requestAnimationFrame(renderRhythmChart);
    }
  }

  function openBottomSheet() {
    if (window.innerWidth > 960) return;
    el.sheetBackdrop.classList.add('open'); el.bottomSheet.classList.add('open');
    el.bottomSheet.setAttribute('aria-hidden', 'false');
  }
  function closeBottomSheet(clearSelection = false) {
    if (state.variantAbort) { state.variantAbort.abort(); state.variantAbort = null; }
    el.sheetBackdrop.classList.remove('open'); el.bottomSheet.classList.remove('open');
    el.bottomSheet.setAttribute('aria-hidden', 'true');
    if (clearSelection) clearIssueSelection();
  }

  // Сбрасываем выделение и возвращаем все обычные подчёркивания в абзаце (фикс залипания Анафоры / Онканья)
  function clearIssueSelection() {
    if (!state.selectedIssueId) return;
    const prevIss = state.analysis ? state.analysis.issues.find(i => i.id === state.selectedIssueId) : null;
    state.selectedIssueId = null;
    if (prevIss && prevIss.isParaLevel) {
      const sy = window.scrollY;
      renderChapterPaper();
      renderIssueList();
      window.scrollTo({ top: sy });
    } else {
      document.querySelectorAll('[data-issue-id].selected').forEach(n => n.classList.remove('selected'));
    }
    renderActiveIssue();
  }

  function selectIssue(id, scrollMark = false, openSheet = true) {
    // Повторный клик по уже выбранной плашке на десктопе снимает фокус и возвращает все подчёркивания
    if (id === state.selectedIssueId && !scrollMark && window.innerWidth > 960) {
      clearIssueSelection();
      return;
    }
    const prevIss = state.analysis && state.selectedIssueId ? state.analysis.issues.find(i => i.id === state.selectedIssueId) : null;
    const nextIss = state.analysis ? state.analysis.issues.find(i => i.id === id) : null;
    const needPaperRedraw = Boolean((prevIss && prevIss.isParaLevel) || (nextIss && nextIss.isParaLevel));

    state.selectedIssueId = id;
    if (needPaperRedraw) {
      const sy = window.scrollY;
      renderChapterPaper();
      renderIssueList();
      window.scrollTo({ top: sy });
    } else {
      document.querySelectorAll('[data-issue-id].selected').forEach(n => n.classList.remove('selected'));
      document.querySelectorAll(`[data-issue-id="${id}"]`).forEach(n => n.classList.add('selected'));
    }
    renderActiveIssue();
    if (openSheet) openBottomSheet();
    if (scrollMark) {
      const t = el.chapterPaper.querySelector(`[data-issue-id="${id}"]`);
      if (t) t.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function stepIssue(dir) {
    const list = getFilteredIssues();
    if (!list.length) return;
    const idx = list.findIndex(i => i.id === state.selectedIssueId);
    selectIssue(list[idx === -1 ? 0 : (idx + dir + list.length) % list.length].id, true, true);
  }

  // Book Bible / Presets modal (визуальный конструктор js/books.js)
  function renderPresetsModal(selectedBook) {
    el.chkShowPersonal.checked = state.showPersonalPresets;
    const visible = state.presets.filter(p => !p.personal || state.showPersonalPresets);
    const activeBook = selectedBook || getPreset();
    el.presetGrid.innerHTML = visible.map(p => {
      const hasDoc = Boolean(p.bible_doc && p.bible_doc.trim());
      return `
        <button type="button" class="preset-card${p.id === activeBook.id ? ' active' : ''}" data-pid="${escapeHtml(p.id)}">
          <span class="preset-card-title">${escapeHtml(p.name)}</span>
          <span class="preset-card-sub">${escapeHtml(p.subtitle || (p.personal ? 'Личный пресет' : 'Моя книга'))}</span>
          ${hasDoc ? `<span class="preset-card-badge">Библия .txt/.md ✓</span>` : ''}
        </button>
      `;
    }).join('');
    if (K.Books) {
      K.Books.fill(activeBook, state.presets);
    } else {
      el.presetJsonArea.value = JSON.stringify(activeBook, null, 2);
      el.presetJsonErr.classList.add('hidden');
    }
  }

  function openPresetsModal() { el.menuPopover.classList.remove('open'); renderPresetsModal(); el.presetsModal.classList.add('open'); }
  function closePresetsModal() { el.presetsModal.classList.remove('open'); }

  // API modal (раздельное хранение ключей для DeepSeek / Gemini / OpenRouter)
  function renderApiSavedBadges() {
    if (!el.apiSavedBadges) return;
    const names = { gemini: 'Gemini', deepseek: 'DeepSeek', openrouter: 'OpenRouter' };
    el.apiSavedBadges.innerHTML = Object.entries(names).map(([id, label]) => {
      const has = Boolean(state.api.keys && state.api.keys[id]);
      const isAct = el.apiProviderSelect.value === id;
      return `<button type="button" class="api-badge${has ? ' saved' : ''}${isAct ? ' current' : ''}" data-api-prov="${id}">${label}: ${has ? 'ключ сохранён ✓' : 'нет ключа'}</button>`;
    }).join('');
  }
  function fillModelSuggestions() {
    const list = PROVIDER_MODELS[el.apiProviderSelect.value] || [];
    el.modelSuggestions.innerHTML = list.map(m => `<option value="${m}">`).join('');
  }
  function openApiModal() {
    el.apiProviderSelect.value = state.api.provider;
    fillModelSuggestions();
    el.apiModelInput.value = (state.api.models && state.api.models[state.api.provider]) || state.api.model;
    el.apiKeyInput.value = (state.api.keys && state.api.keys[state.api.provider]) || state.api.key || '';
    el.apiStyleInput.value = state.api.style || '';
    if (el.apiVoiceSampleInput) el.apiVoiceSampleInput.value = state.api.voiceSample || '';
    el.apiTestStatus.textContent = '';
    renderApiSavedBadges();
    el.apiModal.classList.add('open');
  }
  function closeApiModal() { el.apiModal.classList.remove('open'); }

  // Help modal
  function renderHelpModes() {
    if (!el.helpModesList) return;
    el.helpModesList.innerHTML = Object.values(MODES).map(m => `
      <div class="help-item${m.id === state.modeId ? ' active-mode' : ''}">
        <div class="help-item-head">
          <strong>${escapeHtml(m.name)}</strong>
          ${m.id === state.modeId ? '<span class="status-chip ok">Активен</span>' : ''}
        </div>
        <p>${escapeHtml(m.shortDesc)}</p>
        <div class="help-meta"><b>Проверяет:</b> ${escapeHtml(m.checksSummary)}</div>
        <div class="help-meta muted"><b>Не трогает:</b> ${escapeHtml(m.skipsSummary)}</div>
      </div>
    `).join('');
  }
  function openHelpModal() {
    el.menuPopover.classList.remove('open');
    renderHelpModes();
    el.helpModal.classList.add('open');
  }
  function closeHelpModal() { el.helpModal.classList.remove('open'); }

  // Stress Test Bench Modal (Шаг 3.4)
  function renderStressBenchList() {
    if (!el.stressBenchList || !K.StressTest) return;
    el.stressBenchList.innerHTML = K.StressTest.BENCHMARKS.map(bm => `
      <div class="stress-bench-row">
        <div class="stress-bench-meta">
          <strong>${escapeHtml(bm.title)}</strong>
          <span>${escapeHtml(bm.subtitle)}</span>
        </div>
        <button type="button" class="btn btn-sm" data-load-bm="${escapeHtml(bm.id)}">В редактор</button>
      </div>
    `).join('');
  }

  function renderStressResults() {
    if (!el.stressResults) return;
    const blocks = [];
    if (state.lastStressLocal) {
      const loc = state.lastStressLocal;
      blocks.push(`
        <div class="stress-card ${loc.pass ? 'pass' : 'fail'}">
          <div class="stress-card-head">
            <span>Слой 1 · 3 эталона</span>
            <span class="${loc.pass ? 'stress-pill-pass' : 'stress-pill-fail'}">${loc.pass ? 'ALL PASS' : 'ЕСТЬ FAIL'}</span>
          </div>
          ${loc.benchmarks.map(b => `
            <div style="margin-top:4px;">
              <div style="font-size:12.5px;font-weight:700;display:flex;justify-content:space-between;gap:8px;">
                <span>${escapeHtml(b.title)} (${b.words} сл.)</span>
                <span class="${b.pass ? 'stress-pill-pass' : 'stress-pill-fail'}">${b.pass ? 'PASS' : 'FAIL'}</span>
              </div>
              <div class="stress-check-list">
                ${b.checks.map(c => `
                  <div class="stress-check-row">
                    <span class="stress-check-name">${c.pass ? '✓' : '✕'} ${escapeHtml(c.name)}</span>
                    <span class="stress-check-val">${escapeHtml(c.actual)}</span>
                  </div>
                `).join('')}
              </div>
            </div>
          `).join('')}
        </div>
      `);
      const unitsPass = loc.units.every(u => u.pass);
      blocks.push(`
        <div class="stress-card ${unitsPass ? 'pass' : 'fail'}">
          <div class="stress-card-head">
            <span>Фильтры Слоя 2 и анти-галлюцинация (${loc.units.length} ловушек)</span>
            <span class="${unitsPass ? 'stress-pill-pass' : 'stress-pill-fail'}">${loc.units.filter(u => u.pass).length}/${loc.units.length} PASS</span>
          </div>
          <div class="stress-check-list">
            ${loc.units.map(u => `
              <div class="stress-check-row">
                <span class="stress-check-name">${u.pass ? '✓' : '✕'} ${escapeHtml(u.name)}</span>
                <span class="stress-check-val">${escapeHtml(u.actual)}</span>
              </div>
            `).join('')}
          </div>
        </div>
      `);
    }

    if (state.lastStressLive) {
      const live = state.lastStressLive;
      blocks.push(`
        <div class="stress-card ${live.pass ? 'pass' : 'fail'}">
          <div class="stress-card-head">
            <span>Слой 2 · Живой API (${escapeHtml(live.model)})</span>
            <span class="${live.pass ? 'stress-pill-pass' : 'stress-pill-fail'}">${live.pass ? 'ALL PASS' : 'ЕСТЬ FAIL'}</span>
          </div>
          ${live.results.map(r => `
            <div style="margin-top:4px;">
              <div style="font-size:12.5px;font-weight:700;display:flex;justify-content:space-between;gap:8px;">
                <span>${escapeHtml(r.title)}</span>
                <span class="${r.pass ? 'stress-pill-pass' : 'stress-pill-fail'}">${r.pass ? 'PASS' : 'FAIL'}</span>
              </div>
              <div class="stress-check-list">
                ${r.checks.map(c => `
                  <div class="stress-check-row">
                    <span class="stress-check-name">${c.pass ? '✓' : '✕'} ${escapeHtml(c.name)}</span>
                    <span class="stress-check-val">${escapeHtml(c.actual)}</span>
                  </div>
                `).join('')}
              </div>
            </div>
          `).join('')}
        </div>
      `);
    }

    el.stressResults.innerHTML = blocks.length
      ? blocks.join('')
      : '<div class="empty-note">Нажмите «Прогнать Слой 1 + фильтры», чтобы мгновенно проверить движок и анти-галлюцинационный фильтр.</div>';
  }

  function openStressModal() {
    el.menuPopover.classList.remove('open');
    closeHelpModal();
    try {
      renderStressBenchList();
      if (!state.lastStressLocal && K.StressTest) {
        state.lastStressLocal = K.StressTest.runLocalSuite();
      }
      renderStressResults();
    } catch (err) {
      showToast('Ошибка стенда: ' + err.message);
    }
    if (el.stressModal) el.stressModal.classList.add('open');
  }
  function closeStressModal() {
    if (state.stressAbort) { state.stressAbort.abort(); state.stressAbort = null; }
    if (el.stressModal) el.stressModal.classList.remove('open');
  }

  /* ==========================================================================
     9. EVENT LISTENERS
     ========================================================================== */
  let draftT = null;
  el.sourceText.addEventListener('input', () => { updateLiveCounter(); clearTimeout(draftT); draftT = setTimeout(saveDraft, 400); });
  el.chkMonoFont.addEventListener('change', () => el.sourceText.classList.toggle('mono', el.chkMonoFont.checked));
  el.btnInsertDemo.addEventListener('click', () => {
    if (el.sourceText.value.trim()) return;
    el.sourceText.value = DEMO_TEXT;
    state.modeId = 'prose';
    el.modeSegmented.querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === 'prose'));
    updateLiveCounter(); runAnalysis(true);
    showToast('Загружен демонстрационный отрывок');
  });

  el.modeSegmented.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-mode]');
    if (!btn || btn.dataset.mode === state.modeId) return;
    const nextMode = MODES[btn.dataset.mode];
    const hadAi = Boolean(state.deepAiVerdict);
    if (hadAi && nextMode) {
      const ok = await askConfirm({
        title: `Сменить режим на «${nextMode.name}»?`,
        message: 'Текущий «ИИ-аудит» будет сброшен, потому что у нового режима другие правила стиля.\n\nРезультаты «Правописания» и все ваши правки сохранятся.',
        okLabel: 'Переключить режим'
      });
      if (!ok) return;
    }
    state.modeId = btn.dataset.mode;
    state.deepAiIssues = []; state.deepAiVerdict = null;
    if (state.xrayLayer === 'ai_deep') state.xrayLayer = 'all';
    el.modeSegmented.querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('active', b === btn));
    saveOpts(); syncMenuLabels();
    if (el.sourceText.value.trim()) runAnalysis(state.activeTab === 'xray');
    showToast(hadAi ? `Режим: ${getMode().name} (ИИ-аудит сброшен, Правописание сохранено)` : `Режим: ${getMode().name}`);
  });

  el.tabEditor.addEventListener('click', () => setTab('editor'));
  el.tabXray.addEventListener('click', () => setTab('xray'));
  el.btnAnalyze.addEventListener('click', () => {
    if (!el.sourceText.value.trim()) { showToast('Сначала вставьте текст'); return; }
    state.xrayLayer = 'all';
    state.activeCategories = new Set(Object.keys(CATEGORIES));
    state.activeSeverity = 'all';
    runAnalysis(true);
    showToast('Проверка завершена');
  });
  if (el.btnSpelling) el.btnSpelling.addEventListener('click', runSpellingCheck);
  el.btnAiAudit.addEventListener('click', runDeepAiAudit);
  if (el.btnFullAi) el.btnFullAi.addEventListener('click', runFullAiCheck);
  el.btnCancelAi.addEventListener('click', () => { if (state.aiAbort) state.aiAbort.abort(); });

  // Menu popover
  el.btnMenu.addEventListener('click', (e) => { e.stopPropagation(); el.menuPopover.classList.toggle('open'); });
  document.addEventListener('click', (e) => { if (!el.menuPopover.contains(e.target) && e.target !== el.btnMenu) el.menuPopover.classList.remove('open'); });

  function togglePov() {
    state.opts.pov = state.opts.pov === '3rd' ? '1st' : '3rd';
    saveOpts(); syncMenuLabels();
    if (state.analysis) runAnalysis(false);
    const pov = POV_MODES[state.opts.pov] || POV_MODES['3rd'];
    showToast(`${pov.menuLabel} — ${pov.desc}`);
  }
  el.menuPovToggle.addEventListener('click', togglePov);
  if (el.btnPovPill) el.btnPovPill.addEventListener('click', togglePov);
  const PROFANITY_ORDER = ['star', 'ban', 'off'];
  el.menuSiteStd.addEventListener('click', () => {
    const cur = state.opts.profanityMode || 'star';
    const next = PROFANITY_ORDER[(PROFANITY_ORDER.indexOf(cur) + 1) % PROFANITY_ORDER.length];
    state.opts.profanityMode = next;
    state.opts.profanityStar = next !== 'off';
    saveOpts(); syncMenuLabels();
    if (state.analysis) runAnalysis(false);
    showToast((PROFANITY_MODES[next] && PROFANITY_MODES[next].toast) || el.menuSiteStdLabel.textContent);
  });
  el.menuYoToggle.addEventListener('click', () => {
    state.opts.yoStrict = !state.opts.yoStrict;
    saveOpts(); syncMenuLabels();
    if (state.analysis) runAnalysis(false);
  });
  el.menuOpenPresets.addEventListener('click', openPresetsModal);
  el.btnPresets.addEventListener('click', openPresetsModal);
  if (el.btnHelpModal) el.btnHelpModal.addEventListener('click', openHelpModal);
  if (el.menuOpenHelp) el.menuOpenHelp.addEventListener('click', openHelpModal);
  if (el.btnInlineHelp) el.btnInlineHelp.addEventListener('click', openHelpModal);
  if (el.btnCloseHelp) el.btnCloseHelp.addEventListener('click', closeHelpModal);
  if (el.btnOkHelp) el.btnOkHelp.addEventListener('click', closeHelpModal);
  if (el.helpModal) el.helpModal.addEventListener('click', (e) => { if (e.target === el.helpModal) closeHelpModal(); });
  if (el.menuOpenStress) el.menuOpenStress.addEventListener('click', openStressModal);
  if (el.btnOpenStressFromHelp) el.btnOpenStressFromHelp.addEventListener('click', openStressModal);
  if (el.btnCloseStress) el.btnCloseStress.addEventListener('click', closeStressModal);
  if (el.btnOkStress) el.btnOkStress.addEventListener('click', closeStressModal);
  if (el.stressModal) el.stressModal.addEventListener('click', (e) => { if (e.target === el.stressModal) closeStressModal(); });
  if (el.btnRunStressLocal) {
    el.btnRunStressLocal.addEventListener('click', () => {
      if (!K.StressTest) return;
      state.lastStressLocal = K.StressTest.runLocalSuite();
      renderStressResults();
      showToast(state.lastStressLocal.pass ? 'Слой 1 и фильтры: все тесты PASS ✓' : 'Есть замечания FAIL — см. таблицу');
    });
  }
  if (el.btnRunStressLive) {
    el.btnRunStressLive.addEventListener('click', async () => {
      if (!K.StressTest) return;
      if (!state.api.key) { closeStressModal(); openApiModal(); showToast('Сначала подключите API-ключ'); return; }
      state.stressAbort = new AbortController();
      el.btnRunStressLive.disabled = true;
      el.btnCancelStressLive.classList.remove('hidden');
      el.stressProgress.classList.remove('hidden');
      el.stressProgressFill.style.width = '5%';
      try {
        state.lastStressLive = await K.StressTest.runLiveAiSuite({
          api: state.api,
          signal: state.stressAbort.signal,
          onProgress: (pct, label) => {
            if (label) el.stressProgressText.textContent = label;
            el.stressProgressFill.style.width = `${pct}%`;
          }
        });
        renderStressResults();
        showToast(state.lastStressLive.pass ? 'Живой стресс-тест Слоя 2: PASS ✓' : 'Слой 2: есть FAIL — скопируйте отчёт');
      } catch (err) {
        if (err && err.name === 'AbortError') showToast('Стресс-тест остановлен');
        else showToast('Ошибка API в стресс-тесте: ' + err.message);
      } finally {
        el.btnRunStressLive.disabled = false;
        el.btnCancelStressLive.classList.add('hidden');
        el.stressProgress.classList.add('hidden');
        state.stressAbort = null;
      }
    });
  }
  if (el.btnCancelStressLive) {
    el.btnCancelStressLive.addEventListener('click', () => { if (state.stressAbort) state.stressAbort.abort(); });
  }
  if (el.btnCopyStressReport) {
    el.btnCopyStressReport.addEventListener('click', () => {
      if (!K.StressTest) return;
      if (!state.lastStressLocal) state.lastStressLocal = K.StressTest.runLocalSuite();
      const txt = K.StressTest.formatReportText(state.lastStressLocal, state.lastStressLive, state.api.key);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(() => showToast('Отчёт стресс-теста (без ключа) скопирован')).catch(() => fallbackCopy(txt));
      } else fallbackCopy(txt);
    });
  }
  if (el.stressBenchList) {
    el.stressBenchList.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-load-bm]');
      if (!btn || !K.StressTest) return;
      const bm = K.StressTest.BENCHMARKS.find(x => x.id === btn.dataset.loadBm);
      if (!bm) return;
      if (el.sourceText.value.trim()) {
        const ok = await askConfirm({
          title: 'Загрузить эталон в редактор?',
          message: `Текущий текст в редакторе будет заменён на «${bm.title}».`,
          okLabel: 'Заменить текст'
        });
        if (!ok) return;
      }
      el.sourceText.value = bm.text;
      state.modeId = bm.mode;
      state.opts = { ...state.opts, ...bm.opts };
      state.ignoredKeys.clear(); state.undoStack = []; state.session = null;
      state.deepAiIssues = []; state.deepAiVerdict = null; state.spellingIssues = []; state.spellingVerdict = null;
      state.xrayLayer = 'all';
      if (K.AI && K.AI.resetLogs) K.AI.resetLogs();
      el.modeSegmented.querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === state.modeId));
      saveOpts(); syncMenuLabels(); updateLiveCounter();
      closeStressModal();
      runAnalysis(true);
      showToast(`Загружен ${bm.title}`);
    });
  }
  el.verdictRow.addEventListener('click', (e) => {
    if (e.target.closest('.js-open-help')) { openHelpModal(); return; }
    if (e.target.closest('.js-copy-techlog')) {
      copyFullTechLog();
    }
  });

  // File import (.txt, .md, .fb2 в UTF-8/Windows-1251, .docx) + drag-and-drop
  async function importChapterFile(file) {
    el.menuPopover.classList.remove('open');
    if (!file) return;
    try {
      const lower = file.name.toLowerCase();
      const buf = await file.arrayBuffer();
      let extracted = '';
      if (lower.endsWith('.docx')) {
        extracted = await extractDocxText(buf);
      } else if (lower.endsWith('.fb2') || lower.endsWith('.xml')) {
        extracted = parseFb2Xml(decodeTextAuto(buf));
      } else if (lower.endsWith('.txt') || lower.endsWith('.md') || !lower.includes('.')) {
        extracted = decodeTextAuto(buf);
      } else {
        throw new Error('Поддерживаются файлы .txt, .md, .fb2 и .docx');
      }
      if (!extracted.trim()) throw new Error('В файле не найден текст');
      el.sourceText.value = extracted;
      state.text = extracted;
      state.ignoredKeys.clear(); state.undoStack = []; state.session = null;
      state.deepAiIssues = []; state.deepAiVerdict = null;
      state.spellingIssues = []; state.spellingVerdict = null;
      state.xrayLayer = 'all';
      if (K.AI && K.AI.resetLogs) K.AI.resetLogs();
      if (el.exportFileName) {
        el.exportFileName.value = file.name.replace(/\.[^.]+$/, '') + ' — чистовик';
      }
      updateLiveCounter(); runAnalysis(true);
      showToast(`Открыт файл: ${file.name}`);
    } catch (err) {
      showToast('Ошибка открытия файла: ' + err.message);
    }
  }

  el.fileInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    importChapterFile(file);
  });

  document.addEventListener('dragover', (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
      e.preventDefault();
      if (el.viewEditor) el.viewEditor.classList.add('dragging');
    }
  });
  document.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget && el.viewEditor) el.viewEditor.classList.remove('dragging');
  });
  document.addEventListener('drop', (e) => {
    if (el.viewEditor) el.viewEditor.classList.remove('dragging');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      e.preventDefault();
      importChapterFile(e.dataTransfer.files[0]);
    }
  });

  el.menuCopy.addEventListener('click', () => {
    el.menuPopover.classList.remove('open');
    const txt = el.sourceText.value;
    if (!txt) { showToast('Нечего копировать'); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(() => showToast('Текст скопирован')).catch(() => fallbackCopy(txt));
    } else fallbackCopy(txt);
  });
  function fallbackCopy(t) {
    const a = document.createElement('textarea'); a.value = t; a.style.position = 'fixed'; a.style.opacity = '0';
    document.body.appendChild(a); a.select(); try { document.execCommand('copy'); showToast('Текст скопирован'); } catch (e) {} document.body.removeChild(a);
  }

  function openExportModal() {
    el.menuPopover.classList.remove('open');
    if (!el.sourceText.value.trim()) { showToast('Текст пуст'); return; }
    if (el.exportModal) el.exportModal.classList.add('open');
  }
  function closeExportModal() {
    if (el.exportModal) el.exportModal.classList.remove('open');
  }
  el.menuDownload.addEventListener('click', openExportModal);
  if (el.btnExportToolbar) el.btnExportToolbar.addEventListener('click', openExportModal);
  if (el.btnCloseExport) el.btnCloseExport.addEventListener('click', closeExportModal);
  if (el.exportModal) {
    el.exportModal.addEventListener('click', (e) => {
      if (e.target === el.exportModal) { closeExportModal(); return; }
      const dlBtn = e.target.closest('[data-export-ext]');
      if (!dlBtn || !K.Export) return;
      const ext = dlBtn.dataset.exportExt;
      const baseName = (el.exportFileName && el.exportFileName.value.trim()) || 'Камертон — чистовик';
      K.Export.download(el.sourceText.value, baseName, ext);
      closeExportModal();
      showToast(`Файл сохранён (.${ext})`);
    });
  }

  function copyFullTechLog() {
    if (!K.AI || !K.AI.formatFullTechLogText) return;
    const txt = K.AI.formatFullTechLogText({
      analysis: state.analysis,
      mode: getMode(),
      preset: getPreset(),
      opts: state.opts,
      api: state.api
    });
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(() => showToast('Единый техлог (без ключа) скопирован')).catch(() => fallbackCopy(txt));
    } else fallbackCopy(txt);
  }

  if (el.btnAutoFixTech) el.btnAutoFixTech.addEventListener('click', applyAutoFixTech);
  if (el.btnUndoFix) el.btnUndoFix.addEventListener('click', undoLastChange);
  if (el.btnCopyTechLog) el.btnCopyTechLog.addEventListener('click', copyFullTechLog);

  if (el.xrayLayerTabs) {
    el.xrayLayerTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-layer]');
      if (!btn) return;
      const layer = btn.dataset.layer;
      state.xrayLayer = layer;
      if (layer === 'spelling') state.activeCategories.add('spelling');
      else if (layer === 'ai_deep') state.activeCategories.add('ai_deep');
      else if (layer === 'all') state.activeCategories = new Set(Object.keys(CATEGORIES));
      clearIssueSelection();
      renderDashboard();
      renderChapterPaper();
      renderIssueList();
    });
  }
  if (el.layerEmptyCta) {
    el.layerEmptyCta.addEventListener('click', (e) => {
      if (e.target.closest('.js-run-spelling-cta')) { runSpellingCheck(); return; }
      if (e.target.closest('.js-run-audit-cta')) { runDeepAiAudit(); return; }
    });
  }

  el.btnClearEditor.addEventListener('click', async () => {
    if (el.sourceText.value.trim()) {
      const ok = await askConfirm({
        title: 'Очистить редактор?',
        message: 'Весь текст главы и текущие результаты проверки будут очищены.',
        okLabel: 'Очистить',
        danger: true
      });
      if (!ok) return;
    }
    el.sourceText.value = ''; state.text = ''; state.analysis = null; state.selectedIssueId = null;
    state.ignoredKeys.clear(); state.undoStack = []; state.session = null; state.deepAiIssues = []; state.deepAiVerdict = null; state.spellingIssues = []; state.spellingVerdict = null; state.xrayLayer = 'all'; if (K.AI && K.AI.resetLogs) K.AI.resetLogs();
    try { localStorage.removeItem(K_DRAFT); } catch (e) {}
    updateLiveCounter(); renderDashboard(); setTab('editor');
  });

  // Theme (весь сайт: Тёмная/Светлая) & Reader Settings (Аа: только лист текста)
  function applyTheme(t) {
    const valid = t === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', valid);
    const isDark = valid === 'dark';
    el.iconSun.classList.toggle('hidden', !isDark);
    el.iconMoon.classList.toggle('hidden', isDark);
    try { localStorage.setItem(K_THEME, valid); } catch (e) {}
    syncReaderUi();
    if (state.analysis) requestAnimationFrame(renderRhythmChart);
  }

  function applyPaperTheme(p) {
    const valid = ['auto', 'light', 'sepia', 'dark', 'contrast'].includes(p) ? p : 'auto';
    state.reader.paper = valid;
    const targets = [el.sourceText, el.chapterPaper].filter(Boolean);
    for (const node of targets) {
      if (valid === 'auto') node.removeAttribute('data-paper');
      else node.setAttribute('data-paper', valid);
    }
  }

  function applyReaderSettings() {
    const fs = Math.min(23, Math.max(13, Number(state.reader.fontSize) || 16.5));
    const al = state.reader.align === 'justify' ? 'justify' : 'left';
    state.reader.fontSize = fs;
    state.reader.align = al;
    if (!state.reader.paper) state.reader.paper = 'auto';
    document.documentElement.style.setProperty('--reader-font-size', fs + 'px');
    document.documentElement.style.setProperty('--reader-text-align', al);
    applyPaperTheme(state.reader.paper);
    try { localStorage.setItem(K_READER, JSON.stringify(state.reader)); } catch (e) {}
    syncReaderUi();
  }

  function syncReaderUi() {
    if (el.readerFontLabel) el.readerFontLabel.textContent = `${state.reader.fontSize} px`;
    if (el.readerPopover) {
      el.readerPopover.querySelectorAll('[data-align]').forEach(b => b.classList.toggle('btn-primary', b.dataset.align === state.reader.align));
      el.readerPopover.querySelectorAll('[data-paper-opt]').forEach(b => b.classList.toggle('active', b.dataset.paperOpt === (state.reader.paper || 'auto')));
    }
  }

  el.btnTheme.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') || 'dark';
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });

  if (el.readerPopover) {
    document.body.appendChild(el.readerPopover);
    let lastReaderAnchor = null;

    function positionReaderPopover(anchor) {
      if (!anchor) return;
      const r = anchor.getBoundingClientRect();
      const popW = Math.min(268, window.innerWidth - 24);
      let left = r.right - popW;
      if (left < 12) left = Math.max(12, r.left);
      if (left + popW > window.innerWidth - 12) left = Math.max(12, window.innerWidth - popW - 12);
      const top = Math.min(window.innerHeight - 310, Math.max(58, r.bottom + 6));
      el.readerPopover.style.left = `${Math.round(left)}px`;
      el.readerPopover.style.right = 'auto';
      el.readerPopover.style.top = `${Math.round(top)}px`;
    }

    const readerTriggers = [el.btnReaderSettings, el.btnReaderSettingsXray].filter(Boolean);
    for (const trig of readerTriggers) {
      trig.addEventListener('mousedown', (e) => e.preventDefault());
      trig.addEventListener('click', (e) => {
        e.stopPropagation();
        el.menuPopover.classList.remove('open');
        const wasOpen = el.readerPopover.classList.contains('open') && lastReaderAnchor === trig;
        if (wasOpen) {
          el.readerPopover.classList.remove('open');
          return;
        }
        lastReaderAnchor = trig;
        positionReaderPopover(trig);
        el.readerPopover.classList.add('open');
        syncReaderUi();
      });
    }

    el.readerPopover.addEventListener('mousedown', (e) => e.preventDefault());
    document.addEventListener('click', (e) => {
      if (!el.readerPopover.contains(e.target) && !readerTriggers.includes(e.target)) {
        el.readerPopover.classList.remove('open');
      }
    });
    window.addEventListener('resize', () => {
      if (el.readerPopover.classList.contains('open') && lastReaderAnchor) positionReaderPopover(lastReaderAnchor);
    });
    el.btnFontDec.addEventListener('click', () => { state.reader.fontSize = Math.round((state.reader.fontSize - 1) * 2) / 2; applyReaderSettings(); });
    el.btnFontInc.addEventListener('click', () => { state.reader.fontSize = Math.round((state.reader.fontSize + 1) * 2) / 2; applyReaderSettings(); });
    el.readerPopover.addEventListener('click', (e) => {
      const ab = e.target.closest('[data-align]');
      if (ab) {
        state.reader.align = ab.dataset.align;
        applyReaderSettings();
        if (state.activeTab === 'editor' && state.reader.align === 'justify') {
          showToast('Выравнивание по ширине включено для листа «Рентгена»');
        }
        return;
      }
      const pb = e.target.closest('[data-paper-opt]');
      if (pb) {
        state.reader.paper = pb.dataset.paperOpt;
        applyReaderSettings();
      }
    });
  }

  // Session Report Modal (Подробный отчёт «Было → Стало» + скачивание .md / .txt)
  function buildSessionReportText(plain = false) {
    if (!state.analysis) return '';
    const { stats, issues } = state.analysis;
    const s = state.session || { initialWords: stats.words, initialLiveliness: 100 - stats.aiRisk, initialTechErrors: stats.techGlossaryErrors || 0, initialTotalIssues: issues.length, journal: [], autoFixed: 0, manualFixes: 0, aiFixes: 0, ignored: 0 };
    const curLive = Math.max(0, 100 - stats.aiRisk);
    const curTech = stats.techGlossaryErrors || 0;
    const curL1 = typeof stats.layer1IssuesCount === 'number' ? stats.layer1IssuesCount : issues.length;
    const dLive = curLive - s.initialLiveliness;
    const lines = [
      `## Отчёт «Камертона» (${getMode().name})`,
      `- **Объём:** ${stats.words.toLocaleString('ru-RU')} слов · ${stats.paragraphs} абз.`,
      `- **Индекс живости (Слой 1):** ${s.initialLiveliness} → **${curLive}** (${dLive >= 0 ? '+' : ''}${dLive})`,
      `- **Технические ошибки (Ё, тире, кавычки, мат):** ${s.initialTechErrors} → **${curTech}**`,
      `- **Находок (Слой 1):** ${s.initialTotalIssues} → **${curL1}**`,
      `- **Применено правок:** авточистка — ${s.autoFixed}, вручную — ${s.manualFixes}, через ИИ — ${s.aiFixes}, скрыто — ${s.ignored}`
    ];
    if (state.spellingVerdict) {
      const sv = state.spellingVerdict;
      lines.push(`- **Правописание (${sv.model || state.api.model}):** ${sv.label} (орф.: ${sv.byKind.ortho || 0}, зап.: ${sv.byKind.punct || 0}, грам.: ${sv.byKind.grammar || 0}, врем.: ${sv.byKind.tense || 0})`);
    }
    if (state.deepAiVerdict) {
      lines.push(`- **ИИ-аудит (${state.deepAiVerdict.model || state.api.model}):** ${state.deepAiVerdict.label} (${state.deepAiVerdict.keptCount} зам.) — ${state.deepAiVerdict.summary}`);
    }
    if (plain) {
      for (let i = 0; i < lines.length; i++) lines[i] = lines[i].replace(/^## /, '').replaceAll('**', '');
    }
    const journal = Array.isArray(s.journal) ? s.journal : [];
    lines.push('', (plain ? '' : '### ') + `Журнал правок: Было → Стало (${journal.length})`);
    if (!journal.length) {
      lines.push('Принятых правок пока нет.');
    } else {
      for (const edit of journal) {
        const row = K.Manuscript.describe(edit);
        lines.push(plain ? row : `- ${row}`);
      }
    }
    return lines.join('\n');
  }

  function openReportModal() {
    if (!state.analysis || !el.reportModal) return;
    const { stats, issues } = state.analysis;
    const s = state.session || { initialWords: stats.words, initialLiveliness: 100 - stats.aiRisk, initialTechErrors: stats.techGlossaryErrors || 0, initialTotalIssues: issues.length, journal: [], autoFixed: 0, manualFixes: 0, aiFixes: 0, ignored: 0 };
    const curLive = Math.max(0, 100 - stats.aiRisk);
    const curTech = stats.techGlossaryErrors || 0;
    const dLive = curLive - s.initialLiveliness;
    const dTech = s.initialTechErrors - curTech;
    const journal = Array.isArray(s.journal) ? s.journal : [];

    el.reportModalBody.innerHTML = `
      <div class="report-grid">
        <div class="report-stat">
          <span class="report-lbl">Живость (Слой 1)</span>
          <strong class="report-num">${s.initialLiveliness} → ${curLive} ${dLive > 0 ? `<span class="rep-up">+${dLive}</span>` : ''}</strong>
        </div>
        <div class="report-stat">
          <span class="report-lbl">Типографика, Ё и мат</span>
          <strong class="report-num">${s.initialTechErrors} → ${curTech} ${dTech > 0 ? `<span class="rep-up">−${dTech}</span>` : ''}</strong>
        </div>
        <div class="report-stat">
          <span class="report-lbl">Находок (Слой 1)</span>
          <strong class="report-num">${s.initialTotalIssues} → ${typeof stats.layer1IssuesCount === 'number' ? stats.layer1IssuesCount : issues.length}</strong>
        </div>
        <div class="report-stat">
          <span class="report-lbl">Объём текста</span>
          <strong class="report-num">${stats.words.toLocaleString('ru-RU')} сл.</strong>
        </div>
      </div>
      <div class="detail-hint">
        <b>Правки за сессию:</b> авточистка — <b>${s.autoFixed}</b> · вручную — <b>${s.manualFixes}</b> · через ИИ — <b>${s.aiFixes}</b> · скрыто — <b>${s.ignored}</b>.
        ${state.spellingVerdict ? `<br><br><b>Правописание (${escapeHtml(state.spellingVerdict.model || state.api.model)}):</b> ${escapeHtml(state.spellingVerdict.label)} (орф.: ${state.spellingVerdict.byKind.ortho || 0}, зап.: ${state.spellingVerdict.byKind.punct || 0}, грам.: ${state.spellingVerdict.byKind.grammar || 0}, врем.: ${state.spellingVerdict.byKind.tense || 0}).` : ''}
        ${state.deepAiVerdict ? `<br><br><b>ИИ-аудит (${escapeHtml(state.deepAiVerdict.model || state.api.model)}):</b> ${escapeHtml(state.deepAiVerdict.label)} (${state.deepAiVerdict.keptCount} зам.) — ${escapeHtml(state.deepAiVerdict.summary)}` : ''}
      </div>
      <div class="journal-title">
        <span>Журнал «Было → Стало»</span>
        <span style="color:var(--text-muted);font-weight:500;">${journal.length} шт.</span>
      </div>
      <div class="journal-wrap">
        ${journal.length
          ? journal.map(edit => `<div class="journal-row">${escapeHtml(K.Manuscript.describe(edit))}</div>`).join('')
          : '<div class="empty-note">Принятых правок пока нет. Примените авточистку или любую правку — они появятся здесь.</div>'}
      </div>
    `;
    el.reportModal.classList.add('open');
  }
  function closeReportModal() { if (el.reportModal) el.reportModal.classList.remove('open'); }
  if (el.btnSessionReport) el.btnSessionReport.addEventListener('click', openReportModal);
  if (el.btnCloseReport) el.btnCloseReport.addEventListener('click', closeReportModal);
  if (el.btnOkReport) el.btnOkReport.addEventListener('click', closeReportModal);
  if (el.reportModal) {
    el.reportModal.addEventListener('click', (e) => {
      if (e.target === el.reportModal) { closeReportModal(); return; }
      const dl = e.target.closest('[data-report-dl]');
      if (dl && K.Export) {
        const ext = dl.dataset.reportDl;
        K.Export.download(buildSessionReportText(ext === 'txt'), 'Камертон — отчёт', ext);
        showToast(`Отчёт скачан (.${ext})`);
      }
    });
  }
  if (el.btnCopyReport) el.btnCopyReport.addEventListener('click', () => {
    const md = buildSessionReportText(false);
    if (!md) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(md).then(() => showToast('Отчёт скопирован в буфер')).catch(() => fallbackCopy(md));
    } else fallbackCopy(md);
  });

  // Filters, paper, issue list, rhythm chart, bottom sheet
  el.metricsStrip.addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-row-cats]');
    if (!tr) return;
    const cats = tr.dataset.rowCats.split(',').filter(Boolean);
    const allCats = Object.keys(CATEGORIES);
    const alreadyFocused = state.activeCategories.size === cats.length && cats.every(c => state.activeCategories.has(c));
    if (alreadyFocused) {
      state.xrayLayer = 'all';
      state.activeCategories = new Set(allCats);
      showToast('Фильтр сброшен: показаны все категории');
    } else {
      state.xrayLayer = cats.length === 1 && (cats[0] === 'spelling' || cats[0] === 'ai_deep') ? cats[0] : 'all';
      state.activeCategories = new Set(cats);
      const name = tr.querySelector('.crit-name')?.textContent?.trim() || 'Фильтр';
      showToast(`Фильтр: ${name}`);
    }
    renderDashboard(); renderChapterPaper(); renderIssueList();
  });

  el.categoryPills.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]'); if (!b) return;
    const k = b.dataset.cat;
    if (state.activeCategories.has(k)) state.activeCategories.delete(k); else state.activeCategories.add(k);
    renderDashboard(); renderChapterPaper(); renderIssueList();
  });
  el.severityPills.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sev]'); if (!b) return;
    state.activeSeverity = b.dataset.sev;
    renderDashboard(); renderChapterPaper(); renderIssueList();
  });
  el.chkGroupIssues.addEventListener('change', () => { state.groupIssues = el.chkGroupIssues.checked; renderIssueList(); });
  el.chapterPaper.addEventListener('click', (e) => { const t = e.target.closest('[data-issue-id]'); if (t) selectIssue(t.dataset.issueId, false, true); });
  el.issueList.addEventListener('click', (e) => { const t = e.target.closest('[data-issue-id]'); if (t) selectIssue(t.dataset.issueId, true, true); });

  el.rhythmChart.addEventListener('click', (e) => {
    if (!state.analysis || !state.analysis.stats.sentenceMeta.length) return;
    const r = el.rhythmChart.getBoundingClientRect();
    const idx = Math.floor(Math.min(0.999, Math.max(0, (e.clientX - r.left) / r.width)) * state.analysis.stats.sentenceMeta.length);
    const s = state.analysis.stats.sentenceMeta[idx];
    if (!s) return;
    el.rhythmPicked.classList.remove('hidden');
    el.rhythmPicked.innerHTML = `<b>Абз. ${s.paraDisplayNum} · ${s.wordCount} сл.:</b> ${escapeHtml(s.text.slice(0, 140))}${s.text.length > 140 ? '…' : ''}`;
  });

  el.sheetBackdrop.addEventListener('click', () => closeBottomSheet(true));
  el.btnSheetClose.addEventListener('click', () => closeBottomSheet(true));
  if (el.btnSheetExpand) {
    const ICON_EXPAND = '<svg class="ic ic-sm" viewBox="0 0 24 24"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
    const ICON_COLLAPSE = '<svg class="ic ic-sm" viewBox="0 0 24 24"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
    el.btnSheetExpand.addEventListener('click', () => {
      state.sheetExpanded = !state.sheetExpanded;
      el.bottomSheet.classList.toggle('expanded', state.sheetExpanded);
      el.btnSheetExpand.innerHTML = state.sheetExpanded ? ICON_COLLAPSE : ICON_EXPAND;
    });
  }
  el.btnSheetPrev.addEventListener('click', () => stepIssue(-1));
  el.btnSheetNext.addEventListener('click', () => stepIssue(1));

  // Book Bible / Presets modal events
  if (K.Books) K.Books.init({ onToast: showToast });
  el.btnClosePresets.addEventListener('click', closePresetsModal);
  el.btnCancelPresets.addEventListener('click', closePresetsModal);
  el.presetsModal.addEventListener('click', (e) => { if (e.target === el.presetsModal) closePresetsModal(); });
  el.presetGrid.addEventListener('click', (e) => {
    const card = e.target.closest('[data-pid]'); if (!card) return;
    const found = state.presets.find(p => p.id === card.dataset.pid);
    if (!found) return;
    if (K.Books) {
      K.Books.fill(found, state.presets);
    } else {
      state.activePresetId = found.id;
      saveOpts(); syncMenuLabels(); renderPresetsModal();
    }
  });
  el.chkShowPersonal.addEventListener('change', async () => {
    const nextShow = el.chkShowPersonal.checked;
    const willSwitchActive = !nextShow && getPreset().personal;
    if (willSwitchActive && state.deepAiVerdict) {
      const ok = await askConfirm({
        title: 'Скрыть личные пресеты и перейти на «Стандарт»?',
        message: 'Текущий «ИИ-аудит» был сделан с личным пресетом и будет сброшен.\n\nРезультаты «Правописания» и ваши правки сохранятся.',
        okLabel: 'Скрыть и переключить'
      });
      if (!ok) {
        el.chkShowPersonal.checked = true;
        return;
      }
      state.deepAiIssues = []; state.deepAiVerdict = null;
      if (state.xrayLayer === 'ai_deep') state.xrayLayer = 'all';
    }
    state.showPersonalPresets = nextShow;
    if (willSwitchActive) state.activePresetId = 'none';
    saveOpts(); syncMenuLabels(); renderPresetsModal();
    if (el.sourceText.value.trim()) runAnalysis(state.activeTab === 'xray');
  });
  el.btnNewPreset.addEventListener('click', () => {
    if (K.Books) K.Books.create(state.presets);
  });
  if (el.btnDeleteBook) {
    el.btnDeleteBook.addEventListener('click', async () => {
      const cur = K.Books && K.Books.selected ? K.Books.selected() : null;
      if (!cur || cur.id === 'none') return;
      const ok = await askConfirm({
        title: `Удалить книгу «${cur.name}»?`,
        message: 'Глоссарий и загруженная Библия этой книги будут удалены из браузера.',
        okLabel: 'Удалить',
        danger: true
      });
      if (!ok) return;
      state.presets = state.presets.filter(p => p.id !== cur.id);
      if (state.activePresetId === cur.id) {
        state.activePresetId = 'none';
        state.deepAiIssues = []; state.deepAiVerdict = null;
      }
      try { localStorage.setItem(K_PRESETS, JSON.stringify(state.presets)); } catch (e) {}
      saveOpts(); syncMenuLabels(); renderPresetsModal();
      if (el.sourceText.value.trim()) runAnalysis(state.activeTab === 'xray');
      showToast(`Книга «${cur.name}» удалена`);
    });
  }
  el.btnSavePreset.addEventListener('click', async () => {
    try {
      const parsed = K.Books ? K.Books.read() : JSON.parse(el.presetJsonArea.value);
      if (!parsed.id || !parsed.name) throw new Error('Обязательны название и идентификатор книги.');
      const changedBook = state.activePresetId !== parsed.id;
      const hadAi = Boolean(state.deepAiVerdict);
      if (changedBook && hadAi) {
        const targetTitle = parsed.id === 'none' ? '«Стандарт»' : `«${parsed.name}»`;
        const ok = await askConfirm({
          title: `Переключить книгу на ${targetTitle}?`,
          message: 'Текущий «ИИ-аудит» будет сброшен, потому что у новой книги другой глоссарий и «Библия».\n\nРезультаты «Правописания» и все ваши правки сохранятся.',
          okLabel: 'Применить книгу'
        });
        if (!ok) return;
      }
      if (parsed.id !== 'none') {
        const idx = state.presets.findIndex(p => p.id === parsed.id);
        if (idx >= 0) state.presets[idx] = parsed; else state.presets.push(parsed);
        try { localStorage.setItem(K_PRESETS, JSON.stringify(state.presets)); } catch (e) {}
      }
      state.activePresetId = parsed.id;
      if (changedBook) {
        state.deepAiIssues = []; state.deepAiVerdict = null;
        if (state.xrayLayer === 'ai_deep') state.xrayLayer = 'all';
      }
      if (parsed.recommendedMode && MODES[parsed.recommendedMode]) {
        state.modeId = parsed.recommendedMode;
        el.modeSegmented.querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === state.modeId));
      }
      saveOpts(); syncMenuLabels(); closePresetsModal();
      if (el.sourceText.value.trim()) runAnalysis(state.activeTab === 'xray');
      showToast(
        parsed.id === 'none'
          ? (changedBook && hadAi ? 'Включён «Стандарт» (ИИ-аудит сброшен, Правописание сохранено)' : 'Включён режим «Стандарт»')
          : (changedBook && hadAi ? `Книга «${parsed.name}» применена (ИИ-аудит сброшен, Правописание сохранено)` : `Книга «${parsed.name}» сохранена и применена`)
      );
    } catch (err) {
      el.presetJsonErr.textContent = err.message;
      el.presetJsonErr.classList.remove('hidden');
    }
  });
  if (el.btnApplyRawJson) {
    el.btnApplyRawJson.addEventListener('click', () => {
      try {
        const parsed = K.Books ? K.Books.normalize(JSON.parse(el.presetJsonArea.value)) : JSON.parse(el.presetJsonArea.value);
        if (K.Books) K.Books.fill(parsed, state.presets);
        el.presetJsonErr.classList.add('hidden');
        showToast('JSON загружен в форму — нажмите «Сохранить и применить»');
      } catch (err) {
        el.presetJsonErr.textContent = 'Ошибка JSON: ' + err.message;
        el.presetJsonErr.classList.remove('hidden');
      }
    });
  }
  el.btnExportPreset.addEventListener('click', () => {
    try {
      const snap = K.Books ? K.Books.read(true) : getPreset();
      const b = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json;charset=utf-8' });
      const u = URL.createObjectURL(b); const a = document.createElement('a'); a.href = u; a.download = `${snap.id || 'book'}.json`; a.click(); URL.revokeObjectURL(u);
    } catch (err) {
      showToast('Не удалось экспортировать: ' + err.message);
    }
  });
  el.importPresetInput.addEventListener('change', (e) => {
    const f = e.target.files[0]; if (!f) return;
    f.text().then(t => {
      try {
        const parsed = K.Books ? K.Books.normalize(JSON.parse(t)) : JSON.parse(t);
        if (K.Books) K.Books.fill(parsed, state.presets);
        el.presetJsonArea.value = JSON.stringify(parsed, null, 2);
        el.presetJsonErr.classList.add('hidden');
        showToast(`Импортирована книга «${parsed.name}» — нажмите «Сохранить и применить»`);
      } catch (err) {
        el.presetJsonErr.textContent = 'Ошибка импорта JSON: ' + err.message;
        el.presetJsonErr.classList.remove('hidden');
      }
    });
    e.target.value = '';
  });
  el.btnResetPresets.addEventListener('click', async () => {
    const ok = await askConfirm({
      title: 'Восстановить базовые пресеты?',
      message: 'Пользовательские правки встроенных книг и добавленные книги будут сброшены к исходному набору.',
      okLabel: 'Сбросить',
      danger: true
    });
    if (!ok) return;
    state.presets = JSON.parse(JSON.stringify(DEFAULT_PRESETS));
    state.activePresetId = 'none';
    try { localStorage.setItem(K_PRESETS, JSON.stringify(state.presets)); } catch (e) {}
    saveOpts(); syncMenuLabels(); renderPresetsModal();
    showToast('Базовые пресеты восстановлены');
  });

  // Тройной клик по заголовку Справки включает/выключает режим отладки (Стенд и Техлог)
  if (el.helpModalTitle) {
    let helpTapCount = 0;
    let helpTapTimer = null;
    el.helpModalTitle.addEventListener('click', () => {
      helpTapCount++;
      clearTimeout(helpTapTimer);
      helpTapTimer = setTimeout(() => { helpTapCount = 0; }, 1100);
      if (helpTapCount >= 3) {
        helpTapCount = 0;
        state.debugMode = !state.debugMode;
        try {
          if (state.debugMode) sessionStorage.setItem(K_DEBUG, '1');
          else sessionStorage.removeItem(K_DEBUG);
        } catch (e) {}
        applyDebugVisibility();
        if (state.analysis) renderDashboard();
        showToast(state.debugMode ? 'Режим отладки включён (Стенд и Техлог доступны)' : 'Режим отладки выключен');
      }
    });
  }

  // API Modal events
  el.btnApiModal.addEventListener('click', openApiModal);
  el.btnCloseApi.addEventListener('click', closeApiModal);
  el.btnCancelApi.addEventListener('click', closeApiModal);
  el.apiModal.addEventListener('click', (e) => { if (e.target === el.apiModal) closeApiModal(); });
  if (el.apiSavedBadges) {
    el.apiSavedBadges.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-api-prov]');
      if (!btn) return;
      el.apiProviderSelect.value = btn.dataset.apiProv;
      el.apiProviderSelect.dispatchEvent(new Event('change'));
    });
  }
  el.apiProviderSelect.addEventListener('change', () => {
    const prov = el.apiProviderSelect.value;
    fillModelSuggestions();
    const savedModel = state.api.models && state.api.models[prov];
    const first = (PROVIDER_MODELS[prov] || [])[0] || '';
    el.apiModelInput.value = savedModel || first;
    el.apiKeyInput.value = (state.api.keys && state.api.keys[prov]) || '';
    el.apiTestStatus.textContent = '';
    renderApiSavedBadges();
  });
  el.btnSaveApi.addEventListener('click', () => {
    const prov = el.apiProviderSelect.value;
    const mod = el.apiModelInput.value.trim() || (PROVIDER_MODELS[prov] || [])[0] || 'gemini-3.5-flash-lite';
    const key = el.apiKeyInput.value.trim();
    const keys = { ...(state.api.keys || {}), [prov]: key };
    const models = { ...(state.api.models || {}), [prov]: mod };
    state.api = {
      provider: prov,
      model: mod,
      key,
      style: el.apiStyleInput.value.trim(),
      voiceSample: el.apiVoiceSampleInput ? el.apiVoiceSampleInput.value.trim() : (state.api.voiceSample || ''),
      keys,
      models
    };
    try { localStorage.setItem(K_API, JSON.stringify(state.api)); } catch (e) {}
    syncMenuLabels(); closeApiModal();
    showToast(key ? `API сохранён (${prov}: ${mod})` : 'Настройки сохранены');
  });
  el.btnClearApi.addEventListener('click', () => {
    const prov = el.apiProviderSelect.value;
    el.apiKeyInput.value = '';
    if (state.api.keys) state.api.keys[prov] = '';
    if (state.api.provider === prov) state.api.key = '';
    try { localStorage.setItem(K_API, JSON.stringify(state.api)); } catch (e) {}
    syncMenuLabels(); renderApiSavedBadges();
    el.apiTestStatus.textContent = `Ключ для ${prov} удалён (ключи других провайдеров сохранены).`;
  });
  el.btnTestApi.addEventListener('click', async () => {
    const testCfg = {
      provider: el.apiProviderSelect.value,
      model: el.apiModelInput.value.trim(),
      key: el.apiKeyInput.value.trim(),
      style: ''
    };
    el.apiTestStatus.textContent = 'Проверяю связь...';
    try {
      const res = await K.AI.testConnection(testCfg);
      el.apiTestStatus.innerHTML = `<span style="color:var(--ok-text);">Успешно: ${escapeHtml(res.msg || 'ОК')} (${escapeHtml(testCfg.model)})</span>`;
    } catch (err) {
      el.apiTestStatus.innerHTML = `<span style="color:var(--err-text);">Ошибка: ${escapeHtml(err.message)}</span>`;
    }
  });

  // Wake-up redraw on mobile tab switch
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      document.body.style.transform = 'translateZ(0)';
      requestAnimationFrame(() => { document.body.style.transform = ''; if (state.analysis && state.activeTab === 'xray') renderRhythmChart(); });
    }
  });
  window.addEventListener('resize', () => { if (state.analysis && state.activeTab === 'xray') renderRhythmChart(); });

  /* ==========================================================================
     10. INIT
     ========================================================================== */
  try {
    const sp = localStorage.getItem(K_PRESETS);
    state.presets = (sp && JSON.parse(sp).length) ? JSON.parse(sp) : JSON.parse(JSON.stringify(DEFAULT_PRESETS));
    const ap = localStorage.getItem(K_ACTIVE_PRESET);
    if (ap && state.presets.some(p => p.id === ap)) state.activePresetId = ap;
    const sh = localStorage.getItem(K_SHOW_PERSONAL);
    if (sh !== null) state.showPersonalPresets = sh === '1';
    const sm = localStorage.getItem(K_MODE);
    if (sm && MODES[sm]) state.modeId = sm;
    const so = localStorage.getItem(K_OPTS);
    if (so) {
      const parsedOpts = JSON.parse(so);
      if (!parsedOpts.profanityMode && typeof parsedOpts.profanityStar === 'boolean') {
        parsedOpts.profanityMode = parsedOpts.profanityStar ? 'star' : 'off';
      }
      state.opts = { ...state.opts, ...parsedOpts };
    }
    const sa = localStorage.getItem(K_API);
    if (sa) {
      const parsedApi = JSON.parse(sa);
      const mergedKeys = { gemini: '', deepseek: '', openrouter: '', ...(parsedApi.keys || {}) };
      const mergedModels = { gemini: 'gemini-3.5-flash-lite', deepseek: 'deepseek-chat', openrouter: 'deepseek/deepseek-chat', ...(parsedApi.models || {}) };
      const prov = parsedApi.provider || 'gemini';
      if (parsedApi.key && !mergedKeys[prov]) mergedKeys[prov] = parsedApi.key;
      if (parsedApi.model) mergedModels[prov] = parsedApi.model;
      state.api = {
        provider: prov,
        model: mergedModels[prov],
        key: mergedKeys[prov] || '',
        style: parsedApi.style || '',
        voiceSample: parsedApi.voiceSample || '',
        keys: mergedKeys,
        models: mergedModels
      };
    }
    const sr = localStorage.getItem(K_READER);
    if (sr) state.reader = { ...state.reader, ...JSON.parse(sr) };
    const savedTheme = localStorage.getItem(K_THEME) || 'dark';
    if (!state.reader.paper && (savedTheme === 'sepia' || savedTheme === 'contrast')) {
      state.reader.paper = savedTheme;
    }
    applyTheme(savedTheme === 'light' ? 'light' : 'dark');
    applyReaderSettings();
    const sd = localStorage.getItem(K_DRAFT);
    if (sd) el.sourceText.value = sd;
  } catch (e) {
    state.presets = JSON.parse(JSON.stringify(DEFAULT_PRESETS));
    applyTheme('dark');
  }

  el.modeSegmented.querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === state.modeId));
  applyDebugVisibility();
  syncMenuLabels();
  updateLiveCounter();

})(window.Kamerton = window.Kamerton || {});
