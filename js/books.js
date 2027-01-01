/* ==========================================================================
   КАМЕРТОН — ВИЗУАЛЬНАЯ «БИБЛИЯ КНИГИ» И ЗАГРУЗКА .TXT/.MD (js/books.js)
   Шаг 4.2: конструктор глоссария без сырого JSON, сохранение donor_code_overuse,
   подгрузка реальных многораздельных Библий (.txt/.md) с выбором разделов для ИИ.
   ========================================================================== */
(function (K) {
  'use strict';

  const SCOPES = {
    glossary_forbidden: 'Везде',
    narration_only_forbidden: 'В повествовании',
    dialogue_notes: 'В диалогах'
  };
  const LEVELS = {
    error: 'Ошибка',
    warn: 'Внимание',
    info: 'Заметка'
  };

  const $ = (id) => document.getElementById(id);
  const FIELDS = {
    bookName: 'name',
    bookSubtitle: 'subtitle',
    bookAddress: 'address',
    bookWorld: 'world',
    bookStyle: 'style_hint',
    bookVoice: 'voice'
  };

  const SKIP_SECTION_RE = /реестр.*снос|список.*снос|использованн\w*\s+снос|footnotes/i;
  const PRIORITY_SECTION_RE = /метадан|персонаж|геро|реквизит|локац|формулиров|осведомл|матриц/i;
  const NAME_STOP = new Set([
    'Банда', 'Близкие', 'Упомянутые', 'Эпизодические', 'Персонажи', 'Герои', 'Метаданные',
    'Хронология', 'Таймлайн', 'Трекер', 'Матрица', 'Открытые', 'Закреплённый', 'Реестр',
    'Оригинал', 'Охваченные', 'Адаптация', 'Нумерация', 'Стандарт', 'Логика', 'Срок',
    'Эмоции', 'Физиология', 'Арка', 'Прочее', 'Примечание', 'Глава', 'Главы', 'Неделя',
    'Недели', 'Текущие', 'Пройденные', 'Лофт', 'Локации', 'Напитки', 'Закреплённые',
    'Главный', 'Главная', 'Авеню', 'Бани', 'Вавилон', 'Вуди', 'Операция', 'Шоу', 'Капитан',
    'Доктор', 'Мистер', 'Миссис', 'Мисс', 'Сэр', 'Леди', 'Лорд', 'После', 'Перед', 'Через',
    'Около', 'Кроме', 'Внутри', 'Снаружи', 'Вокруг', 'Рядом', 'Также', 'Затем', 'Потом',
    'Однако', 'Потому', 'Поэтому', 'Сначала', 'Иногда', 'Всегда', 'Никогда', 'Только'
  ]);

  let editing = null;
  let selectedSections = new Set();
  let lastParsedSections = [];

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function parseBibleSections(text) {
    const raw = String(text || '').replace(/\r\n?/g, '\n').trim();
    if (!raw) return [];
    const hasH2 = /^##\s+/m.test(raw);
    const splitRe = hasH2 ? /(?=^##\s+)/m : /(?=^#\s+)/m;
    const chunks = raw.split(splitRe).map(s => s.trim()).filter(Boolean);
    const sections = [];
    for (const chunk of chunks) {
      const lines = chunk.split('\n');
      const first = lines[0].trim();
      const m = first.match(/^#{1,3}\s+(.+)$/);
      if (m) {
        const title = m[1].trim();
        const body = lines.slice(1).join('\n').trim();
        if (!body && chunks.length > 1) continue;
        sections.push({
          title,
          body: body || first,
          full: chunk,
          chars: chunk.length,
          defaultSelected: !SKIP_SECTION_RE.test(title)
        });
      } else {
        sections.push({
          title: 'Текст Библии',
          body: chunk,
          full: chunk,
          chars: chunk.length,
          defaultSelected: true
        });
      }
    }
    return sections;
  }

  function compileBibleForAi(preset, maxChars = 22000, compact = false) {
    if (!preset || !preset.bible_doc || !String(preset.bible_doc).trim()) return '';
    const sections = parseBibleSections(preset.bible_doc);
    if (!sections.length) return '';
    const hasCustomSel = Array.isArray(preset.bible_sections);
    const chosenSet = hasCustomSel ? new Set(preset.bible_sections) : null;
    let picked = sections.filter(s => (chosenSet ? chosenSet.has(s.title) : s.defaultSelected));
    if (!picked.length) return '';

    if (compact) {
      const hi = picked.filter(s => PRIORITY_SECTION_RE.test(s.title));
      const lo = picked.filter(s => !PRIORITY_SECTION_RE.test(s.title));
      picked = [...hi, ...lo];
    }

    const parts = [];
    let used = 0;
    for (const s of picked) {
      const block = s.full;
      if (used + block.length <= maxChars) {
        parts.push(block);
        used += block.length + 2;
      } else {
        const left = maxChars - used;
        if (left > 240) {
          parts.push(block.slice(0, left - 20).trimEnd() + '\n[…раздел сокращён]');
        }
        break;
      }
    }
    return parts.join('\n\n');
  }

  function extractNamesFromBible(text) {
    const sections = parseBibleSections(text);
    const charSec = sections.find(s => /персонаж|геро|cast|characters/i.test(s.title));
    const source = charSec ? charSec.body : String(text || '');
    const found = new Set();

    const boldRe = /\*\*([А-ЯЁA-Z][а-яёa-z-]+(?:\s+[А-ЯЁA-Z][а-яёa-z-]+)?)\s*:?\*\*/g;
    let m;
    while ((m = boldRe.exec(source)) !== null) {
      const tokens = m[1].trim().split(/\s+/);
      for (const tok of tokens) {
        if (tok.length >= 2 && !NAME_STOP.has(tok) && /^[А-ЯЁA-Z][а-яёa-z-]+$/.test(tok)) {
          found.add(tok);
        }
      }
    }

    if (charSec) {
      const listRe = /(?:[:;,]\s*|—\s*)([А-ЯЁ][а-яё]{2,}(?:-[А-ЯЁ][а-яё]+)?)/g;
      while ((m = listRe.exec(charSec.body)) !== null) {
        const w = m[1].trim();
        if (!NAME_STOP.has(w)) found.add(w);
      }
    }

    return [...found];
  }

  function normalize(p) {
    if (!p || typeof p.name !== 'string' || !p.name.trim() || typeof p.id !== 'string' || !p.id.trim()) {
      throw new Error('Укажите название и идентификатор книги.');
    }
    const result = { ...p };
    result.id = p.id.trim();
    result.name = p.name.trim();
    result.subtitle = typeof p.subtitle === 'string' ? p.subtitle.trim() : '';
    result.address = typeof p.address === 'string' ? p.address.trim() : '';
    result.world = typeof p.world === 'string' ? p.world.trim() : '';
    result.style_hint = typeof p.style_hint === 'string' ? p.style_hint.trim() : '';
    result.voice = typeof p.voice === 'string' ? p.voice.trim() : '';
    result.bible_doc = typeof p.bible_doc === 'string' ? p.bible_doc.replace(/\r\n?/g, '\n').trim() : '';
    result.bible_filename = typeof p.bible_filename === 'string' ? p.bible_filename.trim() : '';
    if (Array.isArray(p.bible_sections)) {
      result.bible_sections = p.bible_sections.map(s => String(s || '').trim()).filter(Boolean);
    } else if (result.bible_doc) {
      result.bible_sections = parseBibleSections(result.bible_doc).filter(s => s.defaultSelected).map(s => s.title);
    } else {
      result.bible_sections = [];
    }

    for (const key of ['whitelist_names', ...Object.keys(SCOPES)]) {
      if (p[key] != null && !Array.isArray(p[key])) throw new Error('Некорректный список ' + key);
      const items = p[key] || [];
      if (key === 'whitelist_names') {
        if (items.some(w => typeof w !== 'string')) throw new Error('Проверьте список имён.');
        result[key] = [...new Set(items.map(w => w.trim()).filter(Boolean))];
      } else {
        result[key] = items.map(rule => {
          if (typeof rule?.find !== 'string' || !rule.find.trim()) throw new Error('Пропущено искомое слово в словаре замен.');
          return {
            ...rule,
            find: rule.find.trim(),
            level: Object.prototype.hasOwnProperty.call(LEVELS, rule.level) ? rule.level : 'warn',
            suggest: String(rule.suggest || rule.replace || 'Сверьте с правилами книги.').trim(),
            replace: rule.replace != null ? String(rule.replace).trim() : ''
          };
        });
      }
    }

    const dco = p.donor_code_overuse;
    if (dco) {
      if (dco.words != null && (!Array.isArray(dco.words) || dco.words.some(w => typeof w !== 'string'))) {
        throw new Error('Проверьте список частых слов (donor_code_overuse).');
      }
      const maxVal = Number(dco.max_per_chapter);
      result.donor_code_overuse = {
        max_per_chapter: Number.isFinite(maxVal) && maxVal >= 1 ? Math.round(maxVal) : 2,
        words: [...new Set((dco.words || []).map(w => w.trim()).filter(Boolean))]
      };
    } else {
      result.donor_code_overuse = { max_per_chapter: 2, words: [] };
    }

    return result;
  }

  function addRule(scope = 'glossary_forbidden', rule = {}) {
    const container = $('bookRules');
    if (!container) return null;
    const row = document.createElement('div');
    row.className = 'rule-row';
    row.innerHTML = `
      <input class="field-input" placeholder="Найти (слово или фразу)" aria-label="Найти">
      <input class="field-input" placeholder="Заменить на (опц.)" aria-label="Заменить на">
      <button type="button" class="btn btn-sm rule-del-btn" title="Удалить правило" aria-label="Удалить правило">×</button>
      <select class="field-select" aria-label="Где искать"></select>
      <select class="field-select" aria-label="Важность"></select>
      <input class="field-input" placeholder="Пояснение для инспектора (необязательно)" aria-label="Пояснение">
    `;
    const [find, replace, del, where, level, hint] = row.children;
    for (const [k, v] of Object.entries(SCOPES)) where.add(new Option(v, k));
    for (const [k, v] of Object.entries(LEVELS)) level.add(new Option(v, k));
    where.value = SCOPES[scope] ? scope : 'glossary_forbidden';
    level.value = LEVELS[rule.level] ? rule.level : 'warn';
    find.value = rule.find || '';
    replace.value = rule.replace || '';
    hint.value = rule.suggest || '';
    del.addEventListener('click', () => {
      row.remove();
      if (!container.childElementCount) addRule();
    });
    container.append(row);
    return find;
  }

  function renderBibleSectionsUi(text, preserveSelection = true) {
    const wrap = $('bookBibleSectionsWrap');
    const listEl = $('bookBibleSections');
    const statsEl = $('bookBibleStats');
    const fileBadge = $('bookBibleFileBadge');
    if (!wrap || !listEl || !statsEl) return;

    const sections = parseBibleSections(text);
    lastParsedSections = sections;

    if (!sections.length) {
      wrap.classList.add('hidden');
      listEl.innerHTML = '';
      statsEl.textContent = 'Документ не загружен — ИИ опирается только на поля выше.';
      if (fileBadge) fileBadge.textContent = '';
      return;
    }

    if (!preserveSelection) {
      selectedSections = new Set(sections.filter(s => s.defaultSelected).map(s => s.title));
    } else {
      const anyMatch = sections.some(s => selectedSections.has(s.title));
      if (!anyMatch && selectedSections.size === 0) {
        selectedSections = new Set(sections.filter(s => s.defaultSelected).map(s => s.title));
      }
    }

    wrap.classList.remove('hidden');
    listEl.innerHTML = sections.map((s, idx) => {
      const checked = selectedSections.has(s.title);
      const kb = s.chars >= 1000 ? `${(s.chars / 1000).toFixed(1)} тыс. зн.` : `${s.chars} зн.`;
      return `
        <label class="bible-sec-chip${checked ? ' checked' : ''}">
          <input type="checkbox" data-sec-idx="${idx}" ${checked ? 'checked' : ''} />
          <span class="bible-sec-title">${escapeHtml(s.title)}</span>
          <span class="bible-sec-size">${kb}</span>
        </label>
      `;
    }).join('');
    updateBibleStats();
  }

  function updateBibleStats() {
    const statsEl = $('bookBibleStats');
    if (!statsEl) return;
    if (!lastParsedSections.length) {
      statsEl.textContent = 'Документ не загружен — ИИ опирается только на поля выше.';
      return;
    }
    const chosen = lastParsedSections.filter(s => selectedSections.has(s.title));
    const totalChars = chosen.reduce((acc, s) => acc + s.chars, 0);
    const fmt = totalChars >= 1000 ? `~${(totalChars / 1000).toFixed(1)} тыс. зн.` : `${totalChars} зн.`;
    const warn = totalChars > 22000 ? ' (превышает лимит 22 тыс. — хвост сократится)' : '';
    statsEl.textContent = `В промпт ИИ пойдёт: ${chosen.length} из ${lastParsedSections.length} разделов (${fmt})${warn}`;
  }

  function syncJsonPreviewFromForm() {
    const area = $('presetJsonArea');
    if (!area || !editing) return;
    try {
      const snap = read(true);
      area.value = JSON.stringify(snap, null, 2);
    } catch (e) {
      area.value = JSON.stringify(editing, null, 2);
    }
  }

  function fill(book, allPresets = []) {
    editing = normalize(book);
    const isDefault = editing.id === 'none';
    const saved = Array.isArray(allPresets) && allPresets.some(p => p.id === editing.id);
    const isBuiltIn = K.Dict && Array.isArray(K.Dict.DEFAULT_PRESETS) && K.Dict.DEFAULT_PRESETS.some(p => p.id === editing.id);

    const delBtn = $('btnDeleteBook');
    if (delBtn) delBtn.classList.toggle('hidden', isDefault || !saved || isBuiltIn);

    const fieldsBox = $('bookFields');
    if (fieldsBox) fieldsBox.classList.toggle('hidden', isDefault);

    const stdNote = $('bookStandardNotice');
    if (stdNote) stdNote.classList.toggle('hidden', !isDefault);

    const saveBtn = $('btnSavePreset');
    if (saveBtn) saveBtn.textContent = isDefault ? 'Применить «Стандарт»' : 'Сохранить и применить';

    for (const [id, key] of Object.entries(FIELDS)) {
      const node = $(id);
      if (node) node.value = editing[key] || '';
    }
    const namesEl = $('bookNames');
    if (namesEl) namesEl.value = editing.whitelist_names.join(', ');

    const overWordsEl = $('bookOveruseWords');
    const overMaxEl = $('bookOveruseMax');
    if (overWordsEl) overWordsEl.value = (editing.donor_code_overuse.words || []).join(', ');
    if (overMaxEl) overMaxEl.value = editing.donor_code_overuse.max_per_chapter || 2;

    const rulesEl = $('bookRules');
    if (rulesEl) {
      rulesEl.replaceChildren();
      for (const scope of Object.keys(SCOPES)) {
        editing[scope].forEach(rule => addRule(scope, rule));
      }
      if (!rulesEl.childElementCount) addRule();
    }

    const docEl = $('bookBibleDoc');
    if (docEl) docEl.value = editing.bible_doc || '';
    const fileBadge = $('bookBibleFileBadge');
    if (fileBadge) fileBadge.textContent = editing.bible_filename ? `Файл: ${editing.bible_filename}` : '';

    if (editing.bible_doc) {
      const parsed = parseBibleSections(editing.bible_doc);
      if (Array.isArray(editing.bible_sections) && editing.bible_sections.length) {
        selectedSections = new Set(editing.bible_sections);
      } else {
        selectedSections = new Set(parsed.filter(s => s.defaultSelected).map(s => s.title));
      }
      renderBibleSectionsUi(editing.bible_doc, true);
    } else {
      selectedSections = new Set();
      renderBibleSectionsUi('', false);
    }

    const grid = $('presetGrid');
    if (grid) {
      for (const b of grid.children) b.classList.toggle('active', b.dataset.pid === editing.id);
    }
    const errEl = $('presetJsonErr');
    if (errEl) errEl.classList.add('hidden');
    syncJsonPreviewFromForm();
  }

  function create(allPresets = []) {
    fill({
      id: 'book-' + Date.now().toString(36),
      name: 'Новая книга',
      subtitle: 'Моя Библия книги',
      personal: false,
      whitelist_names: [],
      glossary_forbidden: [],
      narration_only_forbidden: [],
      dialogue_notes: [],
      donor_code_overuse: { max_per_chapter: 2, words: [] }
    }, allPresets);
    const nameEl = $('bookName');
    if (nameEl) { nameEl.focus(); nameEl.select(); }
  }

  function read(silent = false) {
    if (!editing) throw new Error('Книга не выбрана.');
    if (editing.id === 'none') return editing;
    const book = { ...editing };
    for (const [id, key] of Object.entries(FIELDS)) {
      const node = $(id);
      if (node) book[key] = node.value.trim();
    }
    if (!book.name) {
      if (silent) book.name = editing.name || 'Новая книга';
      else throw new Error('Укажите название книги.');
    }

    const namesEl = $('bookNames');
    book.whitelist_names = namesEl
      ? [...new Set(namesEl.value.split(/[,\n;]/).map(w => w.trim()).filter(Boolean))]
      : [];

    for (const key of Object.keys(SCOPES)) book[key] = [];
    const rulesEl = $('bookRules');
    if (rulesEl) {
      for (const row of rulesEl.children) {
        const [find, replace, , where, level, hint] = Array.from(row.children, n => (n.value || '').trim());
        if (!find && !replace && !hint) continue;
        if (!find || (!replace && !hint)) {
          if (silent) continue;
          throw new Error('Для каждого правила в словаре укажите слово «Найти» и замену или пояснение.');
        }
        book[where].push({
          find,
          replace,
          level,
          suggest: hint || `По словарю книги здесь нужно «${replace}».`
        });
      }
    }

    const overWordsEl = $('bookOveruseWords');
    const overMaxEl = $('bookOveruseMax');
    const maxN = overMaxEl ? Number(overMaxEl.value) : 2;
    book.donor_code_overuse = {
      max_per_chapter: Number.isFinite(maxN) && maxN >= 1 ? Math.round(maxN) : 2,
      words: overWordsEl
        ? [...new Set(overWordsEl.value.split(/[,\n;]/).map(w => w.trim()).filter(Boolean))]
        : []
    };

    const docEl = $('bookBibleDoc');
    book.bible_doc = docEl ? docEl.value.replace(/\r\n?/g, '\n').trim() : '';
    if (book.bible_doc) {
      book.bible_sections = lastParsedSections
        .filter(s => selectedSections.has(s.title))
        .map(s => s.title);
    } else {
      book.bible_sections = [];
      book.bible_filename = '';
    }

    return normalize(book);
  }

  function init(callbacks = {}) {
    const addBtn = $('addRule');
    if (addBtn) addBtn.addEventListener('click', () => { const f = addRule(); if (f) f.focus(); });

    const docEl = $('bookBibleDoc');
    if (docEl) {
      let timer = null;
      docEl.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          const prevCount = lastParsedSections.length;
          renderBibleSectionsUi(docEl.value, prevCount > 0);
        }, 180);
      });
    }

    const secList = $('bookBibleSections');
    if (secList) {
      secList.addEventListener('change', (e) => {
        const cb = e.target.closest('input[data-sec-idx]');
        if (!cb) return;
        const sec = lastParsedSections[Number(cb.dataset.secIdx)];
        if (!sec) return;
        if (cb.checked) selectedSections.add(sec.title);
        else selectedSections.delete(sec.title);
        cb.closest('.bible-sec-chip')?.classList.toggle('checked', cb.checked);
        updateBibleStats();
      });
    }

    const btnAll = $('btnBibleSecAll');
    if (btnAll) {
      btnAll.addEventListener('click', () => {
        selectedSections = new Set(lastParsedSections.map(s => s.title));
        renderBibleSectionsUi(docEl ? docEl.value : '', true);
      });
    }
    const btnNone = $('btnBibleSecNone');
    if (btnNone) {
      btnNone.addEventListener('click', () => {
        selectedSections = new Set();
        renderBibleSectionsUi(docEl ? docEl.value : '', true);
      });
    }

    const fileIn = $('bookBibleFile');
    if (fileIn) {
      fileIn.addEventListener('change', async (e) => {
        const f = e.target.files[0];
        if (!f) return;
        try {
          let txt = '';
          if (K.Utils && K.Utils.decodeTextAuto) {
            txt = K.Utils.decodeTextAuto(await f.arrayBuffer());
          } else {
            txt = await f.text();
          }
          if (docEl) docEl.value = txt.replace(/\r\n?/g, '\n').trim();
          if (editing) editing.bible_filename = f.name;
          const badge = $('bookBibleFileBadge');
          if (badge) badge.textContent = `Файл: ${f.name}`;
          renderBibleSectionsUi(docEl ? docEl.value : '', false);
          if (callbacks.onToast) {
            callbacks.onToast(`Загружена Библия «${f.name}» (${lastParsedSections.length} разд.)`);
          }
        } catch (err) {
          if (callbacks.onToast) callbacks.onToast('Не удалось прочитать файл: ' + err.message);
        }
        e.target.value = '';
      });
    }

    const clearDocBtn = $('btnClearBibleDoc');
    if (clearDocBtn) {
      clearDocBtn.addEventListener('click', () => {
        if (docEl) docEl.value = '';
        if (editing) editing.bible_filename = '';
        selectedSections = new Set();
        renderBibleSectionsUi('', false);
        if (callbacks.onToast) callbacks.onToast('Документ Библии очищен');
      });
    }

    const extractBtn = $('btnExtractBibleNames');
    if (extractBtn) {
      extractBtn.addEventListener('click', () => {
        const text = docEl ? docEl.value : '';
        if (!text.trim()) {
          if (callbacks.onToast) callbacks.onToast('Сначала загрузите или вставьте текст Библии');
          return;
        }
        const extracted = extractNamesFromBible(text);
        if (!extracted.length) {
          if (callbacks.onToast) callbacks.onToast('Имена в документе не распознаны');
          return;
        }
        const namesEl = $('bookNames');
        const current = namesEl
          ? namesEl.value.split(/[,\n;]/).map(w => w.trim()).filter(Boolean)
          : [];
        const curSet = new Set(current.map(w => w.toLowerCase()));
        let added = 0;
        for (const nm of extracted) {
          if (!curSet.has(nm.toLowerCase())) {
            current.push(nm);
            curSet.add(nm.toLowerCase());
            added++;
          }
        }
        if (namesEl) namesEl.value = current.join(', ');
        if (callbacks.onToast) {
          callbacks.onToast(added > 0 ? `Добавлено имён из Библии: ${added}` : 'Все распознанные имена уже есть в списке');
        }
      });
    }

    const jsonDetails = $('bookAdvancedDetails');
    if (jsonDetails) {
      jsonDetails.addEventListener('toggle', () => {
        if (jsonDetails.open) syncJsonPreviewFromForm();
      });
    }
  }

  K.Books = {
    SCOPES,
    LEVELS,
    parseBibleSections,
    compileBibleForAi,
    extractNamesFromBible,
    normalize,
    fill,
    create,
    read,
    syncJsonPreviewFromForm,
    selected: () => editing,
    init
  };
})(window.Kamerton = window.Kamerton || {});
