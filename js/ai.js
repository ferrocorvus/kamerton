/* ==========================================================================
   КАМЕРТОН — МОДУЛЬ ИИ-API, СЛОЙ 2 (js/ai.js)
   Шаг 3.1: раздельная температура по задачам (0.0 / 0.1 / 0.65),
   анти-галлюцинационный JS-фильтр, стабильная оценка без гадания LLM,
   правила 1-го лица и диагностический техлог без API-ключа.
   ========================================================================== */
(function (K) {
  'use strict';

  const DEFAULT_SYSTEM_PROMPT = 'Отвечай строго валидным JSON без markdown-обёртки, пояснений и лишнего текста.';
  let lastTechLog = null;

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

    // 1) Точный поиск по абзацам чанка
    for (let idx = 0; idx < chunkParas.length; idx++) {
      const p = chunkParas[idx];
      const pos = p.text.indexOf(q);
      if (pos !== -1) {
        return {
          chunkPos: idx,
          paraIndex: p.index,
          paraText: p.text,
          matchedQuote: q,
          localStart: pos,
          localEnd: pos + q.length,
          exact: true
        };
      }
    }

    // 2) Мягкий поиск (устойчив к замене «» на "", — на -, ё на е, лишним пробелам)
    const normQ = normalizeWithMap(q).text;
    if (normQ.length < 4) return null;

    for (let idx = 0; idx < chunkParas.length; idx++) {
      const p = chunkParas[idx];
      const np = normalizeWithMap(p.text);
      const pos = np.text.indexOf(normQ);
      if (pos !== -1) {
        const startItem = np.map[pos];
        const endItem = np.map[pos + normQ.length - 1];
        if (!startItem || !endItem) continue;
        const localStart = startItem.origStart;
        const localEnd = endItem.origEnd;
        return {
          chunkPos: idx,
          paraIndex: p.index,
          paraText: p.text,
          matchedQuote: p.text.slice(localStart, localEnd),
          localStart,
          localEnd,
          exact: false
        };
      }
    }
    return null;
  }

  /* --------------------------------------------------------------------------
     Анти-галлюцинационный JS-фильтр находок ИИ-аудита
     -------------------------------------------------------------------------- */
  const TAUTOLOGY_SIGNAL_RE = /(тавтолог|повтор|дублир|дважды\s+употреб|однокорен|слишком\s+часто\s+встреч)/i;

  function extractTargetWord(it) {
    let raw = String(it.target_word || '').trim();
    if (!raw) {
      const src = `${it.title || ''} ${it.reason || ''}`;
      const m = src.match(/[«"']([а-яёА-ЯЁa-zA-Z-]{2,32}(?:\s+[а-яёА-ЯЁa-zA-Z-]{2,20})?)[»"']/);
      if (m) raw = m[1].trim();
    }
    return raw.replace(/^[«"'(\s.,:;!?-]+|[»"') \s.,:;!?-]+$/g, '').trim();
  }

  function countTargetOccurrencesInWindow(targetWord, chunkParas, chunkPos) {
    const clean = targetWord.toLowerCase().replace(/ё/g, 'е').trim();
    if (!clean) return 0;

    // Берём текущий абзац + ближайших соседей (повтор может быть на стыке соседних абзацев)
    const parts = [];
    if (chunkPos > 0) parts.push(chunkParas[chunkPos - 1].text);
    parts.push(chunkParas[chunkPos].text);
    if (chunkPos + 1 < chunkParas.length) parts.push(chunkParas[chunkPos + 1].text);
    const windowText = parts.join(' ').toLowerCase().replace(/ё/g, 'е');

    // Если указано словосочетание (например, «с собой») — считаем точные вхождения фразы
    if (/\s+/.test(clean)) {
      const esc = (K.Utils && K.Utils.escapeRegex)
        ? K.Utils.escapeRegex(clean)
        : clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?:^|[^а-яёa-z])${esc}(?=$|[^а-яёa-z])`, 'gi');
      return (windowText.match(re) || []).length;
    }

    // Одиночное слово: сравниваем по основе (stemRu), а для коротких слов (<4) — точно
    const words = windowText.match(/[а-яёa-z]+/g) || [];
    if (clean.length < 4) {
      let c = 0;
      for (const w of words) if (w === clean) c++;
      return c;
    }
    const stemFn = (K.Utils && K.Utils.stemRu) ? K.Utils.stemRu : (w) => w;
    const targetStem = stemFn(clean);
    let count = 0;
    for (const w of words) {
      if (w.length < 3) continue;
      if (w === clean || stemFn(w) === targetStem) count++;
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

      // Проверка «пустышки» (предложенная замена идентична оригиналу)
      let replaceVal = raw.replace !== undefined && raw.replace !== null ? String(raw.replace).trim() : '';
      if (replaceVal && normalizeSimple(replaceVal) === normalizeSimple(hit.matchedQuote)) {
        dropped.push({ quote: hit.matchedQuote, title, reason, dropReason: 'noop_replace' });
        continue;
      }

      // Анти-галлюцинация для тавтологий / повторов: слово обязано быть названо и реально повторяться >= 2 раз
      const isTautology = kind === 'tautology' || TAUTOLOGY_SIGNAL_RE.test(`${title} ${reason}`);
      let finalTitle = title;
      if (isTautology) {
        const targetWord = extractTargetWord(raw);
        if (!targetWord) {
          dropped.push({ quote: hit.matchedQuote, title, reason, dropReason: 'missing_target_word' });
          continue;
        }
        const occ = countTargetOccurrencesInWindow(targetWord, chunkParas, hit.chunkPos);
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

      // Дедупликация одинаковых находок в одном абзаце
      const dedupKey = `${hit.paraIndex}|${hit.localStart}|${hit.localEnd}`;
      if (seen.has(dedupKey)) {
        dropped.push({ quote: hit.matchedQuote, title: finalTitle, reason, dropReason: 'duplicate_span' });
        continue;
      }
      seen.add(dedupKey);

      const severity = raw.severity === 'error' ? 'error' : 'warn';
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
        replace: replaceVal || undefined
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
    if (errorCount === 0 && rate <= 2.2) {
      return { status: 'ok', label: 'Живой текст', errorCount, warnCount, rate: Number(rate.toFixed(1)) };
    }
    if (rate <= 5.5) {
      return { status: 'warn', label: 'Есть правки', errorCount, warnCount, rate: Number(rate.toFixed(1)) };
    }
    return { status: 'err', label: 'Нужна редактура', errorCount, warnCount, rate: Number(rate.toFixed(1)) };
  }

  /* --------------------------------------------------------------------------
     Специальный блок правил 1-го лица для промптов Слоя 2
     -------------------------------------------------------------------------- */
  function buildPovRulesBlock(opts) {
    if (!opts || opts.pov !== '1st') return '';
    return `
ОСОБЫЕ ПРАВИЛА ДЛЯ ПОВЕСТВОВАНИЯ ОТ 1-ГО ЛИЦА («Я»):
- Анти-«эффект зеркала»: рассказчик не может видеть выражение своего лица, цвет своих глаз или свою позу со стороны (если в сцене нет зеркала/отражения).
- Анти-телепатия: рассказчик не знает напрямую чужих мыслей и скрытых мотивов — только через внешние признаки (взгляд, интонацию, жест) или собственные догадки.
- Бережная чистка «я»: не превращай фразы рассказчика в сухой телеграфный рапорт без подлежащих.`;
  }

  /* --------------------------------------------------------------------------
     Базовый транспорт API (Gemini / DeepSeek / OpenRouter)
     -------------------------------------------------------------------------- */
  async function callAiJsonOnce(apiConfig, promptText, signal, options = {}) {
    const { provider, model, key } = apiConfig || {};
    if (!key) throw new Error('Не указан API-ключ. Откройте «ИИ-API» в шапке.');
    if (!model) throw new Error('Укажите название модели в настройках ИИ-API.');

    const temperature = typeof options.temperature === 'number' ? options.temperature : 0.1;
    const systemPrompt = options.systemPrompt || DEFAULT_SYSTEM_PROMPT;
    const t0 = performance.now ? performance.now() : Date.now();
    let rawText = '';

    if (provider === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
      const body = {
        contents: [{ role: 'user', parts: [{ text: promptText }] }],
        generationConfig: { temperature, responseMimeType: 'application/json' }
      };
      if (systemPrompt) {
        body.systemInstruction = { parts: [{ text: systemPrompt }] };
      }
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
     Живые варианты (шторка правки) — temperature: 0.65
     -------------------------------------------------------------------------- */
  async function fetchAiVariants({ iss, analysis, mode, preset, opts, api, excludeVariants }) {
    const pObj = analysis.paragraphs[iss.paraIdx];
    const prevP = analysis.paragraphs.slice(0, iss.paraIdx).reverse().find(p => !p.isEmpty && !p.isSceneBreak && !p.isInlineFootnote);
    const nextP = analysis.paragraphs.slice(iss.paraIdx + 1).find(p => !p.isEmpty && !p.isSceneBreak && !p.isInlineFootnote);
    const whole = !!iss.isParaLevel;
    const povRules = buildPovRulesBlock(opts);
    const excludeList = Array.isArray(excludeVariants) && excludeVariants.length
      ? `\nНЕ повторяй уже отклонённые формулировки:\n${excludeVariants.slice(-6).map((x, i) => `${i + 1}. «${x}»`).join('\n')}\n`
      : '';

    const prompt = `Ты — профессиональный литературный редактор.
Режим: ${mode.name}. ${mode.aiHint}
${preset.style_hint ? 'Пресет: ' + preset.style_hint : ''}
${api.style ? 'Доп. стиль: ' + api.style : ''}
Повествование: ${opts.pov === '1st' ? '1-е лицо' : '3-е лицо'}. ${opts.yoStrict ? 'Используй букву «ё».' : ''}${povRules}

Контекст до: ${prevP ? prevP.text : '(начало сцены)'}
ТЕКУЩИЙ АБЗАЦ:
${pObj ? pObj.text : iss.text}
Контекст после: ${nextP ? nextP.text : '(конец сцены)'}

Проблема: ${iss.reason}
Фрагмент: «${iss.text}»${excludeList}

Предложи 3–4 живых, разных по интонации варианта исправления строго под контекст сцены. Не сглаживай и не цензурь авторскую интонацию и 18+/жёсткие детали.
${whole
  ? 'Верни 3 варианта переписанного абзаца целиком (isFullPara: true).'
  : 'Верни варианты замены ТОЛЬКО фрагмента «' + iss.text + '» без поломки падежей и пунктуации. Если лучше перестроить весь абзац — ставь isFullPara: true.'}

Строго JSON:
{ "variants": [ { "text": "вариант", "note": "почему лучше (3-6 слов)", "isFullPara": ${whole} } ] }`;

    const res = await callAiJson(api, prompt, undefined, { retries: 1, temperature: 0.65 });
    if (!Array.isArray(res.variants)) throw new Error('Некорректный формат ответа ИИ.');
    return res.variants;
  }

  /* --------------------------------------------------------------------------
     Глубокий ИИ-аудит главы чанками — temperature: 0.1 + анти-галлюцинации
     -------------------------------------------------------------------------- */
  async function runDeepAuditChunks({ bodyParas, mode, preset, opts, api, signal, onProgress }) {
    const MAX_CHUNK_WORDS = 4500;
    const chunks = [];
    let cur = [], wc = 0, totalWords = 0;

    for (const p of bodyParas) {
      const c = (p.text.match(/[а-яёА-ЯЁ*]+/g) || []).length;
      totalWords += c;
      if (wc + c > MAX_CHUNK_WORDS && cur.length) {
        chunks.push({ paras: cur, words: wc });
        cur = [p];
        wc = c;
      } else {
        cur.push(p);
        wc += c;
      }
    }
    if (cur.length) chunks.push({ paras: cur, words: wc });

    const povRules = buildPovRulesBlock(opts);
    const AUDIT_TEMP = 0.1;
    const startedAt = Date.now();

    const techLog = {
      version: '3.1',
      timestamp: new Date().toISOString(),
      task: 'deep_audit',
      provider: api.provider || 'unknown',
      model: api.model || 'unknown',
      temperature: AUDIT_TEMP,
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

    for (let i = 0; i < chunks.length; i++) {
      const chunkObj = chunks[i];
      if (onProgress) {
        onProgress(
          Math.round(((i + 0.25) / chunks.length) * 100),
          chunks.length === 1
            ? `ИИ-аудит (${api.model}): читаю всю главу целиком...`
            : `ИИ-аудит (${api.model}): часть ${i + 1} из ${chunks.length}...`
        );
      }

      const prevTail = i > 0
        ? chunks[i - 1].paras.slice(-3).map(p => p.text).join('\n')
        : '';
      const chunkText = chunkObj.paras.map(p => p.text).join('\n\n');

      const prompt = `Ты — строгий, но бережный литературный редактор и бета-ридер для русскоязычных текстов.
Режим: ${mode.name}. ${mode.aiHint}
Повествование: ${opts && opts.pov === '1st' ? '1-е лицо («я»)' : '3-е лицо («он / она»)'}.
${preset.style_hint ? 'Пресет / лор: ' + preset.style_hint : ''}
${api.style ? 'Доп. стиль: ' + api.style : ''}${povRules}

${prevTail ? 'КОНТЕКСТ ИЗ ПРЕДЫДУЩЕЙ ЧАСТИ (ТОЛЬКО ДЛЯ СПРАВКИ, НЕ ПРАВИТЬ):\n' + prevTail + '\n\n' : ''}Прочитай ${chunks.length === 1 ? 'всю главу целиком' : `часть ${i + 1} из ${chunks.length}`} с учётом общего сюжета и мотивов героев.

ЖЁСТКИЕ ПРАВИЛА (НАРУШЕНИЕ = БРАК):
1. НЕ ВЫДУМЫВАЙ СЮЖЕТНЫЕ ФАКТЫ! Опирайся только на то, что прямо написано в тексте (не придумывай профессии, места работы, отношения или предысторию героев).
2. НЕ ВЫДУМЫВАЙ ОШИБКИ РАДИ ГАЛОЧКИ! Если глава звучит живо и чисто — верни пустой массив "issues": [] и честно напиши это в "verdict".
3. НЕ ЦЕНЗУРЬ и не сглаживай 18+/чувственные/жёсткие сцены, мат со «*» и характерный сленг героев.
4. ТАВТОЛОГИЯ И ПОВТОРЫ: если указываешь повтор или тавтологию (kind: "tautology"), ОБЯЗАТЕЛЬНО заполни поле "target_word" — конкретное повторяющееся слово (или фразу), которое РЕАЛЬНО встречается в этом абзаце минимум 2 раза. Если слово встречается 1 раз — это НЕ повтор, не пиши его!
5. Поле "quote" обязано быть ТОЧНОЙ ДОСЛОВНОЙ цитатой из текста (10–180 символов), без пересказа и без сокращений через «...».
6. Не выставляй числовых баллов и процентов — оценивай только конкретные проблемы (максимум 12 самых важных на часть):
   - "calque": скрытая английская калька, неестественный порядок слов (SVO), неверно переведённые реалии/идиомы;
   - "ai_gloss": «нейросетевой душок», глянцевая гладкость, разжёвывание морали, однотипные концовки;
   - "logic": реальный сбой логики сцены или фактов внутри текста;
   - "dialogue": явная фальшь в реплике (эффект дубляжа, неестественный тон);
   - "tautology": заметный повтор одного и того же слова/образа (только с "target_word"!);
   - "pov": нарушение точки зрения (телепатия / эффект зеркала в 1-м лице).

Строго JSON:
{
  "verdict": "1-2 коротких конкретных предложения без воды: как звучит текст и что главное стоит поправить (если ничего — так и напиши)",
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
        kept: kept.map(x => ({
          paraIndex: x.paraIndex,
          kind: x.kind,
          severity: x.severity,
          title: x.title,
          quote: x.quote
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
    lastTechLog = techLog;

    const summaryText = summaries.length <= 2
      ? summaries.join(' ')
      : summaries.map((s, idx) => `[Ч.${idx + 1}] ${s}`).join(' ');

    return {
      found,
      summary: summaryText || (found.length === 0 ? 'Смысловых замечаний не найдено.' : ''),
      verdictMeta,
      droppedCount: techLog.stats.droppedTotal,
      chunksCount: chunks.length,
      techLog
    };
  }

  function getLastTechLog() {
    return lastTechLog;
  }

  function formatTechLogText(secretKeyToMask) {
    if (!lastTechLog) return '';
    let json = JSON.stringify(lastTechLog, null, 2);
    if (secretKeyToMask && secretKeyToMask.length >= 6) {
      json = json.split(secretKeyToMask).join('[REDACTED_KEY]');
    }
    return `### Техлог Камертон (Слой 2 · без API-ключа)\n\`\`\`json\n${json}\n\`\`\``;
  }

  async function testConnection(apiConfig) {
    return callAiJson(apiConfig, 'Верни строго JSON: {"ok": true, "msg": "Связь установлена"}', undefined, {
      retries: 0,
      temperature: 0.0
    });
  }

  K.AI = {
    callAiJson,
    fetchAiVariants,
    runDeepAuditChunks,
    verifyAndFilterAuditIssues,
    findQuoteInChunk,
    normalizeWithMap,
    computeAuditVerdict,
    getLastTechLog,
    formatTechLogText,
    testConnection
  };
})(window.Kamerton = window.Kamerton || {});
