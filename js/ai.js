/* ==========================================================================
   КАМЕРТОН — МОДУЛЬ ИИ-API, СЛОЙ 2 (js/ai.js)
   Шаг 4.1: стабильный ИИ-аудит (temp: 0.0) + структурный аудит сцен,
   строгий корректор «Правописание» (temp: 0.0, без дублей тире и noop),
   «Живые варианты» с 3 глубинами правки, «Под мой голос», «Ещё варианты»
   без повторов и JS-сверкой фактов «до/после» + единый техлог без ключа.
   ========================================================================== */
(function (K) {
  'use strict';

  const DEFAULT_SYSTEM_PROMPT = 'Отвечай строго валидным JSON без markdown-обёртки, пояснений и лишнего текста.';
  const WORD_TOKEN_RE = /[а-яёА-ЯЁ*]+(?:-[а-яёА-ЯЁ*]+)*/g;

  let lastAuditLog = null;
  let lastSpellingLog = null;
  const lastVariantsLogs = [];

  function countWordsConsistent(text) {
    return (String(text || '').match(WORD_TOKEN_RE) || []).length;
  }

  function parseJsonRobust(rawText) {
    if (!rawText) throw new Error('Модель вернула пустой ответ.');
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
    try {
      return JSON.parse(cleaned);
    } catch (e) {
      const start = cleaned.indexOf('{');
      const end = cleaned.lastIndexOf('}');
      if (start !== -1 && end > start) {
        return JSON.parse(cleaned.slice(start, end + 1));
      }
      throw new Error('Модель вернула неполный или некорректный JSON.');
    }
  }

  /* --------------------------------------------------------------------------
     Мягкая нормализация с картой индексов оригинала (лечит «» vs "" и — vs -)
     -------------------------------------------------------------------------- */
  function normalizeWithMap(str) {
    const out = [];
    const map = [];
    let i = 0;
    while (i < str.length) {
      if (str[i] === '.' && str[i + 1] === '.' && str[i + 2] === '.') {
        out.push('…');
        map.push({ origStart: i, origEnd: i + 3 });
        i += 3;
        continue;
      }
      if (/\s/.test(str[i])) {
        const wsStart = i;
        while (i < str.length && /\s/.test(str[i])) i++;
        if (out.length > 0 && out[out.length - 1] !== ' ') {
          out.push(' ');
          map.push({ origStart: wsStart, origEnd: i });
        }
        continue;
      }
      let ch = str[i].toLowerCase();
      if (ch === 'ё') ch = 'е';
      else if (ch === '«' || ch === '»' || ch === '„' || ch === '“' || ch === '”') ch = '"';
      else if (ch === '—' || ch === '–' || ch === '−') ch = '-';
      else if (ch === '’' || ch === '‘') ch = "'";
      out.push(ch);
      map.push({ origStart: i, origEnd: i + 1 });
      i++;
    }
    while (out.length > 0 && out[out.length - 1] === ' ') {
      out.pop();
      map.pop();
    }
    return { text: out.join(''), map };
  }

  function normalizeSimple(str) {
    return normalizeWithMap(String(str || '')).text;
  }

  function findQuoteInChunk(rawQuote, chunkParas) {
    const q = String(rawQuote || '').trim();
    if (!q) return null;

    for (let idx = 0; idx < chunkParas.length; idx++) {
      const p = chunkParas[idx];
      const baseOff = p.offset || 0;
      const pos = p.text.indexOf(q);
      if (pos !== -1) {
        return {
          chunkPos: idx,
          paraIndex: p.index,
          paraText: p.text,
          matchedQuote: q,
          localStart: baseOff + pos,
          localEnd: baseOff + pos + q.length,
          exact: true
        };
      }
    }

    const normQ = normalizeWithMap(q).text;
    if (normQ.length < 3) return null;

    for (let idx = 0; idx < chunkParas.length; idx++) {
      const p = chunkParas[idx];
      const baseOff = p.offset || 0;
      const np = normalizeWithMap(p.text);
      const pos = np.text.indexOf(normQ);
      if (pos !== -1) {
        const startItem = np.map[pos];
        const endItem = np.map[pos + normQ.length - 1];
        if (!startItem || !endItem) continue;
        const relStart = startItem.origStart;
        const relEnd = endItem.origEnd;
        return {
          chunkPos: idx,
          paraIndex: p.index,
          paraText: p.text,
          matchedQuote: p.text.slice(relStart, relEnd),
          localStart: baseOff + relStart,
          localEnd: baseOff + relEnd,
          exact: false
        };
      }
    }
    return null;
  }

  /* --------------------------------------------------------------------------
     Устойчивое разбиение на чанки (делит даже гигантский абзац по границам слов)
     -------------------------------------------------------------------------- */
  function makeChunks(paragraphs, limit) {
    const chunks = [];
    let paras = [], words = 0, chars = 0, totalWords = 0;
    const maxChars = limit * 12;

    function flush() {
      if (paras.length) chunks.push({ paras, words });
      paras = [];
      words = 0;
      chars = 0;
    }

    function append(p, offset, end, count) {
      if (paras.length && (words + count > limit || chars + (end - offset) > maxChars)) flush();
      paras.push({ index: p.index, text: p.text.slice(offset, end), offset });
      words += count;
      totalWords += count;
      chars += (end - offset);
    }

    for (const p of paragraphs) {
      const text = String(p.text || '');
      const paraWords = countWordsConsistent(text);
      if (paraWords <= limit && text.length <= maxChars) {
        append(p, 0, text.length, paraWords);
        continue;
      }
      // Гигантский абзац режем по границам слов с сохранением точного offset
      let start = 0, count = 0;
      for (const match of text.matchAll(/\S+/g)) {
        if (count > 0 && (count >= limit || match.index - start >= maxChars)) {
          append(p, start, match.index, count);
          start = match.index;
          count = 0;
        }
        count++;
      }
      if (start < text.length) {
        append(p, start, text.length, count || countWordsConsistent(text.slice(start)));
      }
    }
    flush();
    return { chunks, totalWords };
  }

  /* --------------------------------------------------------------------------
     JS-сверка фактов «до/после» (имена, цифры, даты, названия в кавычках)
     -------------------------------------------------------------------------- */
  function extractFactTokens(str) {
    const s = String(str || '');
    const nums = new Set();
    const quoted = new Set();
    const names = new Set();

    // 1) Числа и даты (например, 14, 2005, 50)
    const numRe = /\d+(?:[.,:/-]\d+)*/g;
    let m;
    while ((m = numRe.exec(s)) !== null) nums.add(m[0]);

    // 2) Названия в кавычках «...»
    const qRe = /«([^»]{2,40})»/g;
    while ((m = qRe.exec(s)) !== null) {
      const val = m[1].trim();
      if (val.split(/\s+/).length <= 4) quoted.add(val);
    }

    // 3) Имена собственные с Заглавной буквы в середине фразы (не после . ! ? … : —)
    const nameRe = /[А-ЯЁ][а-яё]{2,}/g;
    const stopSet = (K.Dict && K.Dict.STOP_WORDS) ? K.Dict.STOP_WORDS : new Set();
    while ((m = nameRe.exec(s)) !== null) {
      const w = m[0];
      const lw = w.toLowerCase();
      if (stopSet.has(lw)) continue;
      const before = s.slice(0, m.index).trimEnd();
      if (!before) continue;
      const lastCh = before.slice(-1);
      if (/[.!?…:—–-]/.test(lastCh)) continue;
      names.add(w);
    }

    return { nums, quoted, names };
  }

  function checkFactPreservation(origText, newText) {
    const orig = extractFactTokens(origText);
    const nextLower = String(newText || '').toLowerCase().replace(/ё/g, 'е');
    const stemFn = (K.Utils && K.Utils.stemRu) ? K.Utils.stemRu : (w) => w;
    const nextWords = (nextLower.match(/[а-яa-z0-9]+/g) || []);
    const nextStems = new Set(nextWords.map(w => (w.length >= 4 ? stemFn(w) : w)));

    const missing = [];

    for (const num of orig.nums) {
      if (!String(newText || '').includes(num)) missing.push(num);
    }
    for (const q of orig.quoted) {
      const ql = q.toLowerCase().replace(/ё/g, 'е');
      if (nextLower.includes(ql)) continue;
      // Проверка по основам слов внутри кавычек (чтобы «Вавилоне» -> «Вавилон» и «Харлеи» -> «Харлее» не давали ложной тревоги)
      const qWords = (ql.match(/[а-яa-z0-9]+/g) || []).filter(w => w.length >= 2);
      const allStemsMatch = qWords.length > 0 && qWords.every(w => {
        if (nextLower.includes(w)) return true;
        if (w.length >= 4) {
          const st = stemFn(w);
          return nextStems.has(st) || (st.length >= 4 && nextLower.includes(st));
        }
        return false;
      });
      if (!allStemsMatch) missing.push(`«${q}»`);
    }
    for (const name of orig.names) {
      const nl = name.toLowerCase().replace(/ё/g, 'е');
      const st = nl.length >= 4 ? stemFn(nl) : nl;
      if (!nextLower.includes(nl) && !nextStems.has(st)) {
        missing.push(name);
      }
    }

    return {
      ok: missing.length === 0,
      missing: missing.slice(0, 4)
    };
  }

  /* --------------------------------------------------------------------------
     Защита от урезания авторских деталей (>35% короче оригинала)
     -------------------------------------------------------------------------- */
  function checkLengthShrink(origText, newText) {
    const orig = String(origText || '').trim();
    const next = String(newText || '').trim();
    if (!orig || !next) return { shrunk: false, pct: 0, warning: '' };
    const origWords = countWordsConsistent(orig);
    if (orig.length < 40 && origWords < 6) return { shrunk: false, pct: 0, warning: '' };
    const ratio = (orig.length - next.length) / orig.length;
    if (ratio > 0.35) {
      const pct = Math.round(ratio * 100);
      return {
        shrunk: true,
        pct,
        warning: `Замена короче оригинала на ${pct}% — проверьте, не выкинуты ли авторские детали`
      };
    }
    return { shrunk: false, pct: 0, warning: '' };
  }

  /* --------------------------------------------------------------------------
     Анти-галлюцинационный JS-фильтр находок ИИ-аудита
     -------------------------------------------------------------------------- */
  const TAUTOLOGY_SIGNAL_RE = /(тавтолог|повтор|дублир|дважды\s+употреб|однокорен|слишком\s+часто\s+встреч)/i;

  function extractTargetWord(it) {
    let raw = String(it.target_word || '').trim();
    if (!raw) {
      const src = `${it.title || ''} ${it.reason || ''}`;
      const m = src.match(/[«"']([а-яёА-ЯЁa-zA-Z*-]{2,32}(?:\s+[а-яёА-ЯЁa-zA-Z*-]{2,20})?)[»"']/);
      if (m) raw = m[1].trim();
    }
    return raw.replace(/^[«"'(\s.,:;!?-]+|[»"') \s.,:;!?-]+$/g, '').trim();
  }

  function countTargetOccurrencesInWindow(targetWord, chunkParas, chunkPos, wholeChunk = false) {
    const clean = targetWord.toLowerCase().replace(/ё/g, 'е').trim();
    if (!clean) return 0;

    const fromIdx = wholeChunk ? 0 : Math.max(0, chunkPos - 3);
    const toIdx = wholeChunk ? chunkParas.length - 1 : Math.min(chunkParas.length - 1, chunkPos + 3);
    const parts = [];
    for (let k = fromIdx; k <= toIdx; k++) parts.push(chunkParas[k].text);
    const windowText = parts.join(' ').toLowerCase().replace(/ё/g, 'е');

    if (/\s+/.test(clean)) {
      const esc = (K.Utils && K.Utils.escapeRegex)
        ? K.Utils.escapeRegex(clean)
        : clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?:^|[^а-яёa-z*])${esc}(?=$|[^а-яёa-z*])`, 'gi');
      return (windowText.match(re) || []).length;
    }

    const words = windowText.match(/[а-яёa-z*]+/g) || [];
    if (clean.length < 4) {
      let c = 0;
      for (const w of words) if (w === clean) c++;
      return c;
    }
    const stemFn = (K.Utils && K.Utils.stemRu) ? K.Utils.stemRu : (w) => w;
    const normMask = (w) => w.replace(/\*/g, 'a');
    const targetStem = stemFn(normMask(clean));
    let count = 0;
    for (const w of words) {
      if (w.length < 3) continue;
      if (w === clean || stemFn(normMask(w)) === targetStem) count++;
    }
    return count;
  }

  function verifyAndFilterAuditIssues(rawIssues, chunkParas) {
    const kept = [];
    const dropped = [];
    const seen = new Set();

    if (!Array.isArray(rawIssues)) return { kept, dropped };

    for (const raw of rawIssues) {
      if (!raw || typeof raw !== 'object') {
        dropped.push({ quote: '', title: '', dropReason: 'invalid_object' });
        continue;
      }

      const rawQuote = String(raw.quote || '').trim();
      const title = String(raw.title || 'Смысловой ИИ-аудит').trim();
      const reason = String(raw.reason || '').trim();
      const kind = String(raw.kind || 'other').toLowerCase().trim();

      if (rawQuote.length < 4 || rawQuote.length > 280) {
        dropped.push({ quote: rawQuote.slice(0, 80), title, reason, dropReason: 'bad_quote_length' });
        continue;
      }

      const hit = findQuoteInChunk(rawQuote, chunkParas);
      if (!hit) {
        dropped.push({ quote: rawQuote, title, reason, dropReason: 'quote_not_found' });
        continue;
      }

      let replaceVal = raw.replace !== undefined && raw.replace !== null ? String(raw.replace).trim() : '';
      if (replaceVal && normalizeSimple(replaceVal) === normalizeSimple(hit.matchedQuote)) {
        dropped.push({ quote: hit.matchedQuote, title, reason, dropReason: 'noop_replace' });
        continue;
      }

      const isTautology = kind === 'tautology' || (kind === 'other' && TAUTOLOGY_SIGNAL_RE.test(title));
      let finalTitle = title;
      if (isTautology) {
        const targetWord = extractTargetWord(raw);
        if (!targetWord) {
          dropped.push({ quote: hit.matchedQuote, title, reason, dropReason: 'missing_target_word' });
          continue;
        }
        const isChapterScope = /(в\s+главе|по\s+тексту|по\s+главе|несколько\s+раз|третье|четв[её]ртое|к\s+финалу)/i.test(reason);
        const occ = countTargetOccurrencesInWindow(targetWord, chunkParas, hit.chunkPos, isChapterScope);
        if (occ < 2) {
          dropped.push({
            quote: hit.matchedQuote,
            title,
            reason,
            targetWord,
            foundCount: occ,
            dropReason: 'false_tautology'
          });
          continue;
        }
        if (!finalTitle.toLowerCase().includes(targetWord.toLowerCase())) {
          finalTitle = `${finalTitle} («${targetWord}»)`;
        }
      }

      const dedupKey = `${hit.paraIndex}|${hit.localStart}|${hit.localEnd}`;
      if (seen.has(dedupKey)) {
        dropped.push({ quote: hit.matchedQuote, title: finalTitle, reason, dropReason: 'duplicate_span' });
        continue;
      }
      seen.add(dedupKey);

      const severity = raw.severity === 'error' ? 'error' : 'warn';
      const factCheck = replaceVal ? checkFactPreservation(hit.matchedQuote, replaceVal) : { ok: true, missing: [] };
      const shrinkCheck = replaceVal ? checkLengthShrink(hit.matchedQuote, replaceVal) : { shrunk: false, pct: 0, warning: '' };
      const warnParts = [];
      if (!factCheck.ok) warnParts.push(`Проверьте факты: пропало ${factCheck.missing.join(', ')}`);
      if (shrinkCheck.shrunk) warnParts.push(shrinkCheck.warning);

      kept.push({
        quote: hit.matchedQuote,
        paraIndex: hit.paraIndex,
        localStart: hit.localStart,
        localEnd: hit.localEnd,
        title: finalTitle,
        severity,
        kind,
        target_word: raw.target_word ? String(raw.target_word).trim() : undefined,
        reason: reason || 'Смысловое замечание ИИ-аудита.',
        suggest: raw.suggest ? String(raw.suggest).trim() : 'Рекомендация ИИ-аудита.',
        replace: replaceVal || undefined,
        shrinkPct: shrinkCheck.pct || 0,
        factWarning: warnParts.join(' · ')
      });
    }

    return { kept, dropped };
  }

  /* --------------------------------------------------------------------------
     Анти-галлюцинационный и анти-стилевой JS-фильтр «Правописания»
     -------------------------------------------------------------------------- */
  function extractWordsNorm(str) {
    return (String(str || '').toLowerCase().replace(/ё/g, 'е').match(/[а-яa-z0-9*]+/g) || []);
  }

  function isLikelyStyleRewrite(origQuote, replQuote, kind) {
    const w1 = extractWordsNorm(origQuote);
    const w2 = extractWordsNorm(replQuote);
    if (!w1.length || !w2.length) return false;

    if (kind === 'punct') {
      return w1.join(' ') !== w2.join(' ');
    }

    // Разрешаем склейку/разбивку короткого междометия или «что бы» -> «чтобы»
    if (Math.abs(w1.length - w2.length) > 1) return true;

    if (w1.length >= 4) {
      const stemFn = (K.Utils && K.Utils.stemRu) ? K.Utils.stemRu : (w) => w;
      const s1 = w1.map(w => (w.length >= 4 ? stemFn(w) : w));
      const s2 = new Set(w2.map(w => (w.length >= 4 ? stemFn(w) : w)));
      let overlap = 0;
      for (const s of s1) if (s2.has(s)) overlap++;
      if (overlap / s1.length < 0.65) return true;
    }
    return false;
  }

  function verifyAndFilterSpellingIssues(rawIssues, chunkParas, opts) {
    const kept = [];
    const dropped = [];
    const seen = new Set();
    const VALID_KINDS = new Set(['ortho', 'punct', 'grammar', 'tense']);
    const KIND_LABELS = {
      ortho: 'Орфография',
      punct: 'Пунктуация',
      grammar: 'Грамматика',
      tense: 'Сбой времени'
    };

    if (!Array.isArray(rawIssues)) return { kept, dropped };

    for (const raw of rawIssues) {
      if (!raw || typeof raw !== 'object') {
        dropped.push({ quote: '', dropReason: 'invalid_object' });
        continue;
      }

      const rawQuote = String(raw.quote || '').trim();
      const replaceVal = String(raw.replace || '').trim();
      const rawKind = String(raw.kind || 'ortho').toLowerCase().trim();
      const kind = VALID_KINDS.has(rawKind) ? rawKind : 'ortho';
      const rule = String(raw.rule || '').trim();
      const reason = String(raw.reason || rule || '').trim();

      if (rawQuote.length < 2 || rawQuote.length > 220) {
        dropped.push({ quote: rawQuote.slice(0, 80), kind, dropReason: 'bad_quote_length' });
        continue;
      }
      if (!replaceVal) {
        dropped.push({ quote: rawQuote, kind, dropReason: 'empty_replace' });
        continue;
      }

      const hit = findQuoteInChunk(rawQuote, chunkParas);
      if (!hit) {
        dropped.push({ quote: rawQuote, kind, replace: replaceVal, dropReason: 'quote_not_found' });
        continue;
      }

      if (hit.matchedQuote === replaceVal) {
        dropped.push({ quote: hit.matchedQuote, kind, replace: replaceVal, dropReason: 'noop_replace' });
        continue;
      }

      // Не дублируем авточистку пробела после тире «—Слово» -> «— Слово» (уже чинит Слой 1 в 1 клик)
      if (hit.matchedQuote.replace(/([—–])([А-ЯЁа-яё])/g, '$1 $2') === replaceVal) {
        dropped.push({ quote: hit.matchedQuote, kind, replace: replaceVal, dropReason: 'dash_space_handled_by_layer1' });
        continue;
      }

      // Если единственное отличие — только е/ё, а в Слое 1 уже включена Ё-фикация
      if (opts && opts.yoStrict && hit.matchedQuote.replace(/ё/g, 'е').replace(/Ё/g, 'Е') === replaceVal.replace(/ё/g, 'е').replace(/Ё/g, 'Е')) {
        dropped.push({ quote: hit.matchedQuote, kind, replace: replaceVal, dropReason: 'yo_handled_by_layer1' });
        continue;
      }

      if (isLikelyStyleRewrite(hit.matchedQuote, replaceVal, kind)) {
        dropped.push({ quote: hit.matchedQuote, kind, replace: replaceVal, reason, dropReason: 'style_rewrite_blocked' });
        continue;
      }

      const dedupKey = `${hit.paraIndex}|${hit.localStart}|${hit.localEnd}`;
      if (seen.has(dedupKey)) {
        dropped.push({ quote: hit.matchedQuote, kind, dropReason: 'duplicate_span' });
        continue;
      }
      seen.add(dedupKey);

      const label = KIND_LABELS[kind] || 'Правописание';
      const shortFrag = hit.matchedQuote.length > 34 ? hit.matchedQuote.slice(0, 32) + '…' : hit.matchedQuote;
      const severity = raw.severity === 'warn' ? 'warn' : 'error';

      kept.push({
        quote: hit.matchedQuote,
        paraIndex: hit.paraIndex,
        localStart: hit.localStart,
        localEnd: hit.localEnd,
        kind,
        title: `${label}: «${shortFrag}»`,
        severity,
        reason: reason || `${label}: требуется корректорская правка.`,
        rule: rule || '',
        replace: replaceVal
      });
    }

    return { kept, dropped };
  }

  /* --------------------------------------------------------------------------
     Стабильный расчёт статуса Слоя 2 (JS-формула вместо гадания LLM)
     -------------------------------------------------------------------------- */
  function computeAuditVerdict(keptIssues, totalWords) {
    const wordsK = Math.max(totalWords / 1000, 0.25);
    const errorCount = keptIssues.filter(i => i.severity === 'error').length;
    const warnCount = keptIssues.length - errorCount;
    const weighted = errorCount * 2.5 + warnCount * 1.0;
    const rate = weighted / wordsK;

    if (keptIssues.length === 0) {
      return { status: 'ok', label: 'Чисто', errorCount, warnCount, rate: 0 };
    }
    if (errorCount === 0 && (keptIssues.length <= 3 || rate <= 2.5)) {
      return { status: 'ok', label: 'Живой текст', errorCount, warnCount, rate: Number(rate.toFixed(1)) };
    }
    if (errorCount === 0 && rate <= 8.5) {
      return { status: 'warn', label: 'Есть правки', errorCount, warnCount, rate: Number(rate.toFixed(1)) };
    }
    if (errorCount <= 1 && rate <= 5.5) {
      return { status: 'warn', label: 'Есть правки', errorCount, warnCount, rate: Number(rate.toFixed(1)) };
    }
    return { status: 'err', label: 'Нужна редактура', errorCount, warnCount, rate: Number(rate.toFixed(1)) };
  }

  function computeSpellingVerdict(keptIssues) {
    const byKind = { ortho: 0, punct: 0, grammar: 0, tense: 0 };
    for (const it of keptIssues) {
      if (byKind[it.kind] !== undefined) byKind[it.kind]++;
    }
    const total = keptIssues.length;
    if (total === 0) return { status: 'ok', label: 'Без ошибок', total, byKind };
    if (total <= 5) return { status: 'warn', label: `${total} прав.`, total, byKind };
    return { status: 'err', label: `${total} ош.`, total, byKind };
  }

  /* --------------------------------------------------------------------------
     Вспомогательные блоки промптов (1-е лицо, мат, «Под мой голос», глубина)
     -------------------------------------------------------------------------- */
  function buildPovRulesBlock(opts) {
    if (!opts || opts.pov !== '1st') return '';
    return `
ОСОБЫЕ ПРАВИЛА ДЛЯ ПОВЕСТВОВАНИЯ ОТ 1-ГО ЛИЦА («Я»):
- Анти-«эффект зеркала»: рассказчик не может видеть выражение своего лица, цвет своих глаз или свою позу со стороны (если в сцене нет зеркала/отражения).
- Анти-телепатия: рассказчик не знает напрямую чужих мыслей и скрытых мотивов — только через внешние признаки (взгляд, интонацию, жест) или собственные догадки.
- Бережная чистка «я»: не превращай фразы рассказчика в сухой телеграфный рапорт без подлежащих.`;
  }

  function buildProfanityRulesBlock(opts) {
    const pm = (opts && opts.profanityMode) || 'star';
    if (pm === 'star') {
      return '\nПРАВИЛО МАТА: если в оригинале есть мат или ты используешь крепкое слово в голосе героя, ОБЯЗАТЕЛЬНО маскируй ровно одну гласную в корне звёздочкой «*» (например: х*й, бл*дь, п*здец, еб*ть). Никогда не пиши открытый мат без «*»!';
    }
    if (pm === 'ban') {
      return '\nПРАВИЛО МАТА: обсценная лексика запрещена даже со звёздочкой — используй только литературные экспрессивные аналоги.';
    }
    return '\nПРАВИЛО МАТА: не цензурь и не сглаживай авторскую лексику и мат.';
  }

  function buildVoiceSampleBlock(api, preset) {
    const parts = [];
    const vs = api && api.voiceSample ? String(api.voiceSample).trim() : '';
    const bv = preset && preset.voice ? String(preset.voice).trim() : '';
    if (bv) parts.push(`Голос этой книги:\n"""\n${bv.slice(0, 1400)}\n"""`);
    if (vs) parts.push(`Общий образец автора («Под мой голос»):\n"""\n${vs.slice(0, 1600)}\n"""`);
    if (!parts.length) return '';
    return `\nОБРАЗЕЦ ГОЛОСА (ориентируйся на этот ритм, интонацию и лексику, НЕ копируй сюжет отсюда):\n${parts.join('\n')}\n`;
  }

  function buildBookBibleBlock(preset, options = {}) {
    if (!preset || preset.id === 'none') return '';
    const maxDocChars = typeof options.maxDocChars === 'number' ? options.maxDocChars : 22000;
    const compact = Boolean(options.compact);
    const lines = [];
    if (preset.name) lines.push(`Книга / проект: ${preset.name}`);
    if (preset.style_hint) lines.push(`Стиль и лор: ${preset.style_hint}`);
    if (preset.address) lines.push(`Обращения, «ты/вы» и речь героев: ${preset.address}`);
    if (preset.world) lines.push(`Правила мира и локализации: ${preset.world}`);
    if (options.includeDoc !== false && preset.bible_doc && K.Books && K.Books.compileBibleForAi) {
      const compiled = K.Books.compileBibleForAi(preset, maxDocChars, compact);
      if (compiled) {
        lines.push(`БИБЛИЯ ПРОЕКТА (ФАКТЫ, ПЕРСОНАЖИ, РЕКВИЗИТ — СТРОГО СВЕРЯЙСЯ, НЕ ПРОТИВОРЕЧЬ):\n"""\n${compiled}\n"""`);
      }
    }
    return lines.length ? '\n' + lines.join('\n') + '\n' : '';
  }

  const DEPTH_PROMPTS = {
    light: 'ГЛУБИНА ПРАВКИ: ЛЁГКАЯ — меняй минимум слов (1–3 слова), максимально сохраняя синтаксис и лексику автора.',
    standard: 'ГЛУБИНА ПРАВКИ: СТАНДАРТ — сбалансированная литературная правка, естественная русская речь без потери авторской интонации.',
    deep: 'ГЛУБИНА ПРАВКИ: ГЛУБОКАЯ — можно смело перестраивать порядок слов, разбивать или сливать фразы для более сильного ритма и выразительности, строго сохраняя факты и регистр сцены.'
  };

  /* --------------------------------------------------------------------------
     Базовый транспорт API (Gemini / DeepSeek / OpenRouter)
     -------------------------------------------------------------------------- */
  async function callAiJsonOnce(apiConfig, promptText, signal, options = {}) {
    const { provider, model, key } = apiConfig || {};
    if (!key) throw new Error('Не указан API-ключ. Откройте «ИИ-API» в шапке.');
    if (!model) throw new Error('Укажите название модели в настройках ИИ-API.');

    const temperature = typeof options.temperature === 'number' ? options.temperature : 0.0;
    const systemPrompt = options.systemPrompt || DEFAULT_SYSTEM_PROMPT;
    const t0 = performance.now ? performance.now() : Date.now();
    let rawText = '';

    if (provider === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const body = {
        contents: [{ role: 'user', parts: [{ text: promptText }] }],
        generationConfig: { temperature, responseMimeType: 'application/json' }
      };
      if (systemPrompt) {
        body.systemInstruction = { parts: [{ text: systemPrompt }] };
      }
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data?.error?.message || `HTTP ${resp.status}`);
      rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } else {
      const endpoint = provider === 'deepseek'
        ? 'https://api.deepseek.com/chat/completions'
        : 'https://openrouter.ai/api/v1/chat/completions';
      const headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` };
      if (provider === 'openrouter') headers['X-Title'] = 'Kamerton Text Inspector';
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          temperature,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: promptText }
          ]
        }),
        signal
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data?.error?.message || `HTTP ${resp.status}`);
      rawText = data?.choices?.[0]?.message?.content || '';
    }

    const durationMs = Math.round((performance.now ? performance.now() : Date.now()) - t0);
    const parsed = parseJsonRobust(rawText);
    if (options.returnMeta) {
      return { data: parsed, rawText, durationMs, temperature };
    }
    return parsed;
  }

  async function callAiJson(apiConfig, promptText, signal, retriesOrOpts = 1) {
    const opts = typeof retriesOrOpts === 'object' && retriesOrOpts !== null
      ? retriesOrOpts
      : { retries: typeof retriesOrOpts === 'number' ? retriesOrOpts : 1 };
    const retries = typeof opts.retries === 'number' ? opts.retries : 1;

    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await callAiJsonOnce(apiConfig, promptText, signal, opts);
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        lastErr = err;
        if (/401|403|api key|invalid.*key|insufficient/i.test(String(err.message || ''))) throw err;
        if (attempt < retries) {
          await new Promise(r => setTimeout(r, 1200));
        }
      }
    }
    throw lastErr;
  }

  /* --------------------------------------------------------------------------
     Живые варианты (шторка правки) — 3 глубины, «Под мой голос», «Ещё варианты»,
     JS-сверка фактов «до/после»
     -------------------------------------------------------------------------- */
  async function fetchAiVariants({ iss, analysis, mode, preset, opts, api, excludeVariants, depth, signal }) {
    const pObj = analysis.paragraphs[iss.paraIdx];
    const prevP = analysis.paragraphs.slice(0, iss.paraIdx).reverse().find(p => !p.isEmpty && !p.isSceneBreak && !p.isInlineFootnote);
    const nextP = analysis.paragraphs.slice(iss.paraIdx + 1).find(p => !p.isEmpty && !p.isSceneBreak && !p.isInlineFootnote);
    const whole = !!iss.isParaLevel;
    const activeDepth = DEPTH_PROMPTS[depth] ? depth : 'standard';
    const povRules = buildPovRulesBlock(opts);
    const profRules = buildProfanityRulesBlock(opts);
    const voiceBlock = buildVoiceSampleBlock(api, preset);
    const bibleBlock = buildBookBibleBlock(preset, { maxDocChars: 6000, compact: true, includeDoc: true });

    const excludeList = Array.isArray(excludeVariants) && excludeVariants.length
      ? `\nНЕ повторяй и НЕ перефразируй близко уже показанные варианты:\n${excludeVariants.slice(-6).map((x, i) => `${i + 1}. «${x}»`).join('\n')}\n`
      : '';

    const prompt = `Ты — опытный литературный редактор живой русской прозы. Твоя задача — починить конкретную шероховатость, НЕ ломая голос автора.
Режим: ${mode.name}. ${mode.aiHint}
${bibleBlock}${api.style ? 'Доп. стиль: ' + api.style : ''}
Повествование: ${opts.pov === '1st' ? '1-е лицо' : '3-е лицо'}. ${opts.yoStrict ? 'Используй букву «ё».' : ''}
${DEPTH_PROMPTS[activeDepth]}${povRules}${profRules}${voiceBlock}

Контекст до: ${prevP ? prevP.text : '(начало сцены)'}
ТЕКУЩИЙ АБЗАЦ:
${pObj ? pObj.text : iss.text}
Контекст после: ${nextP ? nextP.text : '(конец сцены)'}

Проблема: ${iss.reason}
Фрагмент: «${iss.text}»${excludeList}

ЗАПРЕТЫ (КРИТИЧНО):
- ЗАПРЕЩЕНО придумывать вычурные нейро-метафоры («плохо срежиссированный сон», «передоз снотворного», «статист», «в воздухе повисло» и т. п.).
- ЗАПРЕЩЕНО скатываться в дешёвый уличный жаргон («отфутболил», «слился», «кинул»), если такого сленга нет в самой сцене.
- Сохраняй ВСЕ факты, имена, числа, названия, сюжетные уточнения и градус эмоций автора.
- НЕ выкидывай авторские детали и действия ради краткости (даже в варианте «Короче и суше» убирай только словесную воду, не обрезая смысл).

Предложи ровно 3 точных варианта в строго разных ролях:
1. «Точечно» — минимальная правка, максимально близкая к словам автора${whole ? ' (весь абзац, isFullPara: true)' : ' (замена только фрагмента, isFullPara: false)'}.
2. «Короче и суше» — без лишних слов и воды, плотный ритм${whole ? ' (весь абзац, isFullPara: true)' : ' (замена фрагмента, isFullPara: false)'}.
3. «Перестроить фразу» — естественная перестройка синтаксиса всего абзаца целиком в голосе сцены, чтобы убрать проблему не просто синонимом, а лучшей конструкцией (ВСЕГДА ставь isFullPara: true и возвращай весь абзац целиком!).
${whole
  ? 'Все 3 варианта должны содержать переписанный абзац целиком (isFullPara: true).'
  : 'Для вариантов 1 и 2 верни замену ТОЛЬКО фрагмента «' + iss.text + '» без поломки падежей и пунктуации (isFullPara: false). Для варианта 3 перестрой абзац целиком (isFullPara: true).'}

Строго JSON:
{ "variants": [ { "text": "вариант", "note": "роль и суть (3-6 слов)", "isFullPara": ${whole} } ] }`;

    // Для повторной генерации («Ещё варианты») чуть повышаем температуру, чтобы модель дала свежие ходы
    const hasExcl = Array.isArray(excludeVariants) && excludeVariants.length > 0;
    const VAR_TEMP = activeDepth === 'light' ? (hasExcl ? 0.35 : 0.25) : (hasExcl ? 0.58 : 0.42);
    const resp = await callAiJson(api, prompt, signal, { retries: 1, temperature: VAR_TEMP, returnMeta: true });
    const res = resp.data || {};
    if (!Array.isArray(res.variants)) throw new Error('Некорректный формат ответа ИИ.');

    const baselineOrig = whole && pObj ? pObj.text : iss.text;
    const enriched = res.variants
      .filter(v => v && v.text)
      .map(v => {
        const compareOrig = v.isFullPara && pObj ? pObj.text : baselineOrig;
        const fc = checkFactPreservation(compareOrig, v.text);
        const sc = checkLengthShrink(compareOrig, v.text);
        const warns = [];
        if (!fc.ok) warns.push(`Проверьте факты: пропало ${fc.missing.join(', ')}`);
        if (sc.shrunk) warns.push(sc.warning);
        return {
          text: String(v.text).trim(),
          note: v.note ? String(v.note).trim() : '',
          isFullPara: Boolean(v.isFullPara),
          factWarning: warns.join(' · ')
        };
      });

    lastVariantsLogs.push({
      timestamp: new Date().toISOString(),
      provider: api.provider,
      model: api.model,
      depth: activeDepth,
      temperature: VAR_TEMP,
      hasVoiceSample: Boolean(voiceBlock),
      excludedCount: hasExcl ? excludeVariants.length : 0,
      durationMs: resp.durationMs,
      category: iss.category,
      issueTitle: iss.shortTitle,
      quote: iss.text,
      variants: enriched
    });
    if (lastVariantsLogs.length > 5) lastVariantsLogs.shift();

    return enriched;
  }

  /* --------------------------------------------------------------------------
     Вкладка «Правописание» (Слой 2) — строгий корректор, temperature: 0.0
     -------------------------------------------------------------------------- */
  async function runSpellingCheckChunks({ bodyParas, mode, preset, opts, api, signal, onProgress }) {
    const MAX_CHUNK_WORDS = 3500;
    const { chunks, totalWords } = makeChunks(bodyParas, MAX_CHUNK_WORDS);

    const SPELL_TEMP = 0.0;
    const startedAt = Date.now();
    const techLog = {
      version: '4.2.1',
      timestamp: new Date().toISOString(),
      task: 'spelling',
      provider: api.provider || 'unknown',
      model: api.model || 'unknown',
      temperature: SPELL_TEMP,
      mode: mode ? mode.id : 'prose',
      pov: (opts && opts.pov) || '3rd',
      totalWords,
      chunksCount: chunks.length,
      durationMs: 0,
      stats: { rawTotal: 0, keptTotal: 0, droppedTotal: 0, dropReasons: {} },
      chunks: []
    };

    const found = [];

    for (let i = 0; i < chunks.length; i++) {
      const chunkObj = chunks[i];
      if (onProgress) {
        onProgress(
          Math.round(((i + 0.25) / chunks.length) * 100),
          chunks.length === 1
            ? `Правописание (${api.model}): вычитываю главу как строгий корректор...`
            : `Правописание (${api.model}): часть ${i + 1} из ${chunks.length}...`
        );
      }

      const prevTail = i > 0
        ? chunks[i - 1].paras.slice(-3).map(p => p.text).join('\n').slice(-2000)
        : '';
      const chunkText = chunkObj.paras.map(p => p.text).join('\n\n');

      const prompt = `Ты — строгий академический корректор русского языка (правила Розенталя и Лопатина).
ТВОЯ ЕДИНСТВЕННАЯ ЗАДАЧА — находить ОБЪЕКТИВНЫЕ ошибки грамотности, НЕ меняя авторский стиль.
${preset && preset.whitelist_names && preset.whitelist_names.length ? 'Разрешённые имена и термины книги (НЕ считать опечатками): ' + preset.whitelist_names.join(', ') + '.\n' : ''}${preset && preset.address ? 'Уточнения по именам и обращениям книги: ' + preset.address.slice(0, 450) + '\n' : ''}
${prevTail ? 'КОНТЕКСТ ИЗ ПРЕДЫДУЩЕЙ ЧАСТИ (ТОЛЬКО ДЛЯ СПРАВКИ ПО ВРЕМЕНИ ГЛАГОЛОВ, НЕ ПРАВИТЬ):\n' + prevTail + '\n\n' : ''}
ИЩИ ТОЛЬКО 4 КАТЕГОРИИ ОШИБОК:
1. "ortho" — орфография и опечатки (н/нн, слитно/раздельно/дефис, безударные, опечатки, явная путаница паронимов — помни: ОДЕТЬ кого-то [«одеть тебя» — верно!], НАДЕТЬ что-то [«надеть куртку»]).
2. "punct" — явные ошибки пунктуации (пропущенные или лишние запятые в причастных/деепричастных оборотах, вводных, обращениях, сложных предложениях, стыках союзов, ошибки знаков в прямой речи).
   ПАМЯТКА ПО РОЗЕНТАЛЮ (НЕ ОШИБАЙСЯ!): на стыке союзов «поэтому, когда…», «и, если…», «но, хотя…» запятая МЕЖДУ союзами ОБЯЗАТЕЛЬНА, если дальше в предложении НЕТ второй части двойного союза «то / так / но»! Запятая убирается ТОЛЬКО в конструкциях вида «поэтому когда…, то…». Никогда не предлагай удалять верную запятую в «Поэтому, когда…» без «то»!
3. "grammar" — сбитые падежи, роды, числа, предлоги и согласование («рыжеволосого стюарда, стоящую», «об Джастина», «по завершению», «несколько человек сказал»).
4. "tense" — немотивированный случайный скачок глагольного времени (прошедшее ↔ настоящее ↔ будущее) в авторском повествовании. НЕ трогай переходы времени в прямой речи, внутренних мыслях, воспоминаниях и общих утверждениях.

ЖЕЛЕЗНЫЕ ЗАПРЕТЫ (НАРУШЕНИЕ = БРАК):
- НИКОГДА не добавляй запись, если "replace" совпадает с "quote"! Если не знаешь точного корректорского исправления без переписывания стиля — ПРОПУСТИ фрагмент (лексическую кальку разберёт другой модуль).
- НОЛЬ ПРАВОК СТИЛЯ! Не заменяй авторские слова синонимами, не добавляй новых слов, не переписывай фразы.
- НЕ трогай пробел после тире «—Слово», прямые кавычки и замену «е» на «ё» (это чинит авточистка Слоя 1).
- НЕ трогай разговорный сленг, мат со «*», авторские тире «—», эмоциональный парцеллят и 18+ сцены.
- НЕ выдумывай ошибки ради галочки! Если ошибок нет — верни "issues": [].
- "quote" должен быть коротким ДОСЛОВНЫМ фрагментом из текста (2–12 слов).
- "replace" обязан отличаться от "quote" ТОЛЬКО исправлением конкретной ошибки.
- Максимум 25 самых явных ошибок на часть.

Строго JSON:
{
  "issues": [
    {
      "quote": "точная короткая цитата с ошибкой",
      "replace": "та же цитата с исправленной ошибкой",
      "kind": "ortho"|"punct"|"grammar"|"tense",
      "severity": "error"|"warn",
      "reason": "что именно неверно (коротко, 4-12 слов)",
      "rule": "краткое правило русского языка (3-8 слов)"
    }
  ]
}

ТЕКСТ:
${chunkText}`;

      const resp = await callAiJson(api, prompt, signal, {
        retries: 1,
        temperature: SPELL_TEMP,
        returnMeta: true
      });
      const res = resp.data || {};
      const rawList = Array.isArray(res.issues) ? res.issues : [];
      const { kept, dropped } = verifyAndFilterSpellingIssues(rawList, chunkObj.paras, opts);

      found.push(...kept);
      techLog.stats.rawTotal += rawList.length;
      techLog.stats.keptTotal += kept.length;
      techLog.stats.droppedTotal += dropped.length;
      for (const d of dropped) {
        techLog.stats.dropReasons[d.dropReason] = (techLog.stats.dropReasons[d.dropReason] || 0) + 1;
      }
      techLog.chunks.push({
        index: i + 1,
        words: chunkObj.words,
        durationMs: resp.durationMs,
        rawCount: rawList.length,
        keptCount: kept.length,
        droppedCount: dropped.length,
        kept: kept.map(x => ({
          paraIndex: x.paraIndex,
          kind: x.kind,
          quote: x.quote,
          replace: x.replace,
          rule: x.rule
        })),
        dropped
      });

      if (onProgress) {
        onProgress(Math.round(((i + 1) / chunks.length) * 100));
      }
    }

    techLog.durationMs = Date.now() - startedAt;
    const verdictMeta = computeSpellingVerdict(found);
    techLog.verdictMeta = verdictMeta;
    lastSpellingLog = techLog;

    return {
      found,
      verdictMeta,
      droppedCount: techLog.stats.droppedTotal,
      chunksCount: chunks.length,
      techLog
    };
  }

  /* --------------------------------------------------------------------------
     Глубокий ИИ-аудит главы чанками — temperature: 0.0 + структурный аудит сцен
     -------------------------------------------------------------------------- */
  async function runDeepAuditChunks({ bodyParas, mode, preset, opts, api, signal, onProgress }) {
    const MAX_CHUNK_WORDS = 4500;
    const { chunks, totalWords } = makeChunks(bodyParas, MAX_CHUNK_WORDS);

    const povRules = buildPovRulesBlock(opts);
    const profRules = buildProfanityRulesBlock(opts);
    const voiceBlock = buildVoiceSampleBlock(api, preset);
    const bibleBlock = buildBookBibleBlock(preset, { maxDocChars: 22000, compact: false, includeDoc: true });
    const AUDIT_TEMP = 0.0;
    const startedAt = Date.now();

    const techLog = {
      version: '4.2.1',
      timestamp: new Date().toISOString(),
      task: 'deep_audit',
      provider: api.provider || 'unknown',
      model: api.model || 'unknown',
      temperature: AUDIT_TEMP,
      hasVoiceSample: Boolean(voiceBlock),
      mode: mode ? mode.id : 'prose',
      pov: (opts && opts.pov) || '3rd',
      totalWords,
      chunksCount: chunks.length,
      durationMs: 0,
      stats: { rawTotal: 0, keptTotal: 0, droppedTotal: 0, dropReasons: {} },
      chunks: []
    };

    const found = [];
    const summaries = [];
    const sceneNotes = [];

    for (let i = 0; i < chunks.length; i++) {
      const chunkObj = chunks[i];
      if (onProgress) {
        onProgress(
          Math.round(((i + 0.25) / chunks.length) * 100),
          chunks.length === 1
            ? `ИИ-аудит (${api.model}): читаю всю главу и структуру сцен...`
            : `ИИ-аудит (${api.model}): часть ${i + 1} из ${chunks.length}...`
        );
      }

      const prevTail = i > 0
        ? chunks[i - 1].paras.slice(-3).map(p => p.text).join('\n').slice(-2000)
        : '';
      const chunkText = chunkObj.paras.map(p => p.text).join('\n\n');

      const prompt = `Ты — строгий, но бережный литературный редактор и бета-ридер для русскоязычных текстов.
Режим: ${mode.name}. ${mode.aiHint}
Повествование: ${opts && opts.pov === '1st' ? '1-е лицо («я»)' : '3-е лицо («он / она»)'}.
${bibleBlock}${api.style ? 'Доп. стиль: ' + api.style : ''}${povRules}${profRules}${voiceBlock}

${prevTail ? 'КОНТЕКСТ ИЗ ПРЕДЫДУЩЕЙ ЧАСТИ (ТОЛЬКО ДЛЯ СПРАВКИ, НЕ ПРАВИТЬ):\n' + prevTail + '\n\n' : ''}Прочитай ${chunks.length === 1 ? 'всю главу целиком' : `часть ${i + 1} из ${chunks.length}`} с учётом общего сюжета и мотивов героев.

ЖЁСТКИЕ ПРАВИЛА (НАРУШЕНИЕ = БРАК):
1. НЕ ВЫДУМЫВАЙ СЮЖЕТНЫЕ ФАКТЫ! Опирайся только на то, что прямо написано в тексте (и в Библии проекта, если она передана выше).
2. НЕ ВЫДУМЫВАЙ ОШИБКИ РАДИ ГАЛОЧКИ! Если глава звучит живо и чисто — верни пустой массив "issues": [] и "scene_audit": [].
3. НЕ ЦЕНЗУРЬ и не сглаживай 18+/чувственные/жёсткие сцены и характерный сленг героев.
4. ТАВТОЛОГИЯ И ПОВТОРЫ: для kind: "tautology" ОБЯЗАТЕЛЬНО укажи "target_word" — конкретное слово/фразу, реально повторяющуюся минимум 2 раза рядом.
5. Поле "quote" обязано быть ТОЧНОЙ ДОСЛОВНОЙ цитатой из текста (10–180 символов), без пересказа и без сокращений через «...».
6. НЕ УРЕЗАЙ АВТОРСКИЕ ДЕТАЛИ В "replace"! Предлагая замену, ОБЯЗАТЕЛЬНО сохраняй все сюжетные уточнения, действия, ощущения, названия и оттенки смысла из исходной "quote". ЗАПРЕЩЕНО сокращать предложение, выкидывая подробности ради сухости.
7. Оценивай 2 уровня (без числовых процентов):
   Уровень А — "issues" (до 12 самых важных точечных замечаний на часть):
   - "calque": скрытая английская калька, неестественный порядок слов (SVO), неверно переведённые реалии/идиомы;
   - "ai_gloss": «нейросетевой душок», глянцевая гладкость, шаблонные образы;
   - "logic": реальный сбой логики сцены или фактов внутри текста;
   - "dialogue": явная фальшь в реплике (эффект дубляжа, неестественный тон);
   - "tautology": заметный повтор одного и того же слова/образа (только с "target_word"!);
   - "pov": нарушение точки зрения (телепатия / эффект зеркала в 1-м лице).
   Уровень Б — "scene_audit" (0–3 коротких пункта по структуре сцен, ТОЛЬКО если проблема реально есть):
   - разжёвывание морали / объяснение того, что читатель уже понял по действию;
   - однотипные «тихие концовки-коды» сцен;
   - провисание темпа или расплывчатые отсылки вместо конкретной детали.

Строго JSON:
{
  "verdict": "1-2 коротких конкретных предложения без воды: как звучит текст и что главное стоит поправить",
  "scene_audit": [
    { "aspect": "Темп / Концовки / Подтекст / Детали", "note": "короткое конкретное наблюдение по сцене (1 предложение)" }
  ],
  "issues": [
    {
      "quote": "точная дословная цитата из текста",
      "kind": "calque"|"ai_gloss"|"logic"|"dialogue"|"tautology"|"pov"|"other",
      "target_word": "конкретное слово (обязательно для tautology, иначе пустая строка)",
      "title": "ярлык 2-4 слова",
      "severity": "error"|"warn",
      "reason": "конкретная причина с опорой на текст",
      "suggest": "короткий совет",
      "replace": "живой вариант вместо quote (или пустая строка)"
    }
  ]
}

ТЕКСТ:
${chunkText}`;

      const resp = await callAiJson(api, prompt, signal, {
        retries: 1,
        temperature: AUDIT_TEMP,
        returnMeta: true
      });
      const res = resp.data || {};
      if (res.verdict) summaries.push(String(res.verdict).trim());
      if (Array.isArray(res.scene_audit)) {
        for (const sn of res.scene_audit) {
          if (sn && sn.note) {
            sceneNotes.push({
              chunk: chunks.length > 1 ? i + 1 : 0,
              aspect: String(sn.aspect || 'Сцена').trim(),
              note: String(sn.note).trim()
            });
          }
        }
      }

      const rawList = Array.isArray(res.issues) ? res.issues : [];
      const { kept, dropped } = verifyAndFilterAuditIssues(rawList, chunkObj.paras);

      found.push(...kept);
      techLog.stats.rawTotal += rawList.length;
      techLog.stats.keptTotal += kept.length;
      techLog.stats.droppedTotal += dropped.length;
      for (const d of dropped) {
        techLog.stats.dropReasons[d.dropReason] = (techLog.stats.dropReasons[d.dropReason] || 0) + 1;
      }
      techLog.chunks.push({
        index: i + 1,
        words: chunkObj.words,
        durationMs: resp.durationMs,
        rawCount: rawList.length,
        keptCount: kept.length,
        droppedCount: dropped.length,
        verdict: res.verdict || '',
        sceneAudit: Array.isArray(res.scene_audit) ? res.scene_audit : [],
        kept: kept.map(x => ({
          paraIndex: x.paraIndex,
          kind: x.kind,
          severity: x.severity,
          title: x.title,
          quote: x.quote,
          replace: x.replace || '',
          factWarning: x.factWarning || ''
        })),
        dropped
      });

      if (onProgress) {
        onProgress(Math.round(((i + 1) / chunks.length) * 100));
      }
    }

    techLog.durationMs = Date.now() - startedAt;
    const verdictMeta = computeAuditVerdict(found, totalWords);
    techLog.verdictMeta = verdictMeta;
    lastAuditLog = techLog;

    const summaryText = summaries.length <= 2
      ? summaries.join(' ')
      : summaries.map((s, idx) => `[Ч.${idx + 1}] ${s}`).join(' ');

    return {
      found,
      summary: summaryText || (found.length === 0 ? 'Смысловых замечаний не найдено.' : ''),
      sceneAudit: sceneNotes,
      verdictMeta,
      droppedCount: techLog.stats.droppedTotal,
      chunksCount: chunks.length,
      techLog
    };
  }

  function getLastTechLog() {
    return lastAuditLog || lastSpellingLog;
  }

  function formatFullTechLogText({ analysis, mode, preset, opts, api }) {
    const payload = {
      kamertonVersion: '4.2.1',
      exportedAt: new Date().toISOString(),
      config: {
        mode: mode ? mode.id : 'prose',
        preset: preset ? preset.id : 'none',
        pov: opts ? opts.pov : '3rd',
        profanityMode: opts ? opts.profanityMode : 'star',
        yoStrict: opts ? Boolean(opts.yoStrict) : true,
        editDepth: opts ? (opts.editDepth || 'standard') : 'standard',
        hasVoiceSample: Boolean((api && api.voiceSample && api.voiceSample.trim()) || (preset && preset.voice && preset.voice.trim())),
        hasBookBibleDoc: Boolean(preset && preset.bible_doc && preset.bible_doc.trim()),
        bookBibleChars: (preset && preset.bible_doc && K.Books && K.Books.compileBibleForAi) ? K.Books.compileBibleForAi(preset, 22000, false).length : 0,
        provider: api ? api.provider : 'none',
        model: api ? api.model : 'none'
      },
      layer1: null,
      layer2: {
        spelling: lastSpellingLog,
        deep_audit: lastAuditLog,
        recent_variants: lastVariantsLogs.slice(-3)
      }
    };

    if (analysis && analysis.stats) {
      const s = analysis.stats;
      const topRules = new Map();
      for (const iss of analysis.issues) {
        if (iss.category === 'ai_deep' || iss.category === 'spelling') continue;
        const k = `${iss.category}: ${iss.shortTitle.replace(/«[^»]+»/g, '«…»')}`;
        topRules.set(k, (topRules.get(k) || 0) + 1);
      }
      const topSorted = Array.from(topRules.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([rule, count]) => ({ rule, count }));

      payload.layer1 = {
        words: s.words,
        paragraphs: s.paragraphs,
        sentences: s.sentences,
        liveliness: Math.max(0, 100 - s.aiRisk),
        burstiness: Number(s.burstiness.toFixed(2)),
        avgLen: Number(s.avgLen.toFixed(1)),
        layer1IssuesCount: s.layer1IssuesCount,
        autoFixCount: s.autoFixCount,
        techGlossaryErrors: s.techGlossaryErrors,
        autoProperCount: (s.autoProperNames || []).length,
        rows: (s.diagnosticRows || []).map(r => ({ id: r.id, value: r.value, status: r.status, penalty: r.penalty })),
        topRules: topSorted
      };
    }

    let json = JSON.stringify(payload, null, 2);
    const keysToMask = [];
    if (api && api.key) keysToMask.push(api.key);
    if (api && api.keys) {
      Object.values(api.keys).forEach(k => { if (k && k.length >= 6) keysToMask.push(k); });
    }
    for (const secret of keysToMask) {
      if (secret && secret.length >= 6) json = json.split(secret).join('[REDACTED_KEY]');
    }
    return `### Техлог Камертон v4.2.1 (Слой 1 + Слой 2 · без API-ключа)\n\`\`\`json\n${json}\n\`\`\``;
  }

  function formatTechLogText(secretKeyToMask) {
    return formatFullTechLogText({ api: { key: secretKeyToMask } });
  }

  async function testConnection(apiConfig) {
    return callAiJson(apiConfig, 'Верни строго JSON: {"ok": true, "msg": "Связь установлена"}', undefined, {
      retries: 0,
      temperature: 0.0
    });
  }

  function resetLogs() {
    lastAuditLog = null;
    lastSpellingLog = null;
    lastVariantsLogs.length = 0;
  }

  K.AI = {
    resetLogs,
    makeChunks,
    callAiJson,
    fetchAiVariants,
    runSpellingCheckChunks,
    runDeepAuditChunks,
    verifyAndFilterAuditIssues,
    verifyAndFilterSpellingIssues,
    checkFactPreservation,
    checkLengthShrink,
    buildBookBibleBlock,
    findQuoteInChunk,
    normalizeWithMap,
    computeAuditVerdict,
    computeSpellingVerdict,
    getLastTechLog,
    formatFullTechLogText,
    formatTechLogText,
    testConnection
  };
})(window.Kamerton = window.Kamerton || {});
