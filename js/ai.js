/* ==========================================================================
   КАМЕРТОН — МОДУЛЬ ИИ-API, СЛОЙ 2 (js/ai.js)
   Поддержка Gemini / DeepSeek / OpenRouter: живые варианты, ИИ-аудит с полным
   контекстом главы (чанки до 4500 слов + авто-повтор при сбое сети/JSON).
   ========================================================================== */
(function (K) {
  'use strict';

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

  async function callAiJsonOnce(apiConfig, promptText, signal) {
    const { provider, model, key } = apiConfig || {};
    if (!key) throw new Error('Не указан API-ключ. Откройте «ИИ-API» в шапке.');
    if (!model) throw new Error('Укажите название модели в настройках ИИ-API.');

    let rawText = '';
    if (provider === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: promptText }] }],
          generationConfig: { temperature: 0.45, responseMimeType: 'application/json' }
        }),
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
          temperature: 0.45,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: 'Отвечай строго валидным JSON без markdown-обёртки и лишнего текста.' },
            { role: 'user', content: promptText }
          ]
        }),
        signal
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data?.error?.message || `HTTP ${resp.status}`);
      rawText = data?.choices?.[0]?.message?.content || '';
    }

    return parseJsonRobust(rawText);
  }

  async function callAiJson(apiConfig, promptText, signal, retries = 1) {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await callAiJsonOnce(apiConfig, promptText, signal);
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

  async function fetchAiVariants({ iss, analysis, mode, preset, opts, api }) {
    const pObj = analysis.paragraphs[iss.paraIdx];
    const prevP = analysis.paragraphs.slice(0, iss.paraIdx).reverse().find(p => !p.isEmpty && !p.isSceneBreak && !p.isInlineFootnote);
    const nextP = analysis.paragraphs.slice(iss.paraIdx + 1).find(p => !p.isEmpty && !p.isSceneBreak && !p.isInlineFootnote);
    const whole = !!iss.isParaLevel;

    const prompt = `Ты — профессиональный литературный редактор.
Режим: ${mode.name}. ${mode.aiHint}
${preset.style_hint ? 'Пресет: ' + preset.style_hint : ''}
${api.style ? 'Доп. стиль: ' + api.style : ''}
Повествование: ${opts.pov === '1st' ? '1-е лицо' : '3-е лицо'}. ${opts.yoStrict ? 'Используй букву «ё».' : ''}

Контекст до: ${prevP ? prevP.text : '(начало сцены)'}
ТЕКУЩИЙ АБЗАЦ:
${pObj ? pObj.text : iss.text}
Контекст после: ${nextP ? nextP.text : '(конец сцены)'}

Проблема: ${iss.reason}
Фрагмент: «${iss.text}»

Предложи 3–4 живых, разных по интонации варианта исправления строго под контекст сцены. Не сглаживай и не цензурь авторскую интонацию.
${whole
  ? 'Верни 3 варианта переписанного абзаца целиком (isFullPara: true).'
  : 'Верни варианты замены ТОЛЬКО фрагмента «' + iss.text + '» без поломки падежей и пунктуации. Если лучше перестроить весь абзац — ставь isFullPara: true.'}

Строго JSON:
{ "variants": [ { "text": "вариант", "note": "почему лучше (3-6 слов)", "isFullPara": ${whole} } ] }`;

    const res = await callAiJson(api, prompt, undefined, 1);
    if (!Array.isArray(res.variants)) throw new Error('Некорректный формат ответа ИИ.');
    return res.variants;
  }

  async function runDeepAuditChunks({ bodyParas, mode, preset, api, signal, onProgress }) {
    const MAX_CHUNK_WORDS = 4500;
    const chunks = [];
    let cur = [], wc = 0;
    for (const p of bodyParas) {
      const c = (p.text.match(/[а-яёА-ЯЁ*]+/g) || []).length;
      if (wc + c > MAX_CHUNK_WORDS && cur.length) { chunks.push(cur); cur = [p]; wc = c; }
      else { cur.push(p); wc += c; }
    }
    if (cur.length) chunks.push(cur);

    const found = [], summaries = [], scores = [];
    for (let i = 0; i < chunks.length; i++) {
      if (onProgress) {
        onProgress(
          Math.round(((i + 0.25) / chunks.length) * 100),
          chunks.length === 1
            ? `ИИ-аудит (${api.model}): читаю всю главу целиком...`
            : `ИИ-аудит (${api.model}): часть ${i + 1} из ${chunks.length}...`
        );
      }

      const prevTail = i > 0
        ? chunks[i - 1].slice(-2).map(p => p.text).join('\n')
        : '';
      const chunkText = chunks[i].map(p => p.text).join('\n\n');

      const prompt = `Ты — опытный литературный редактор и бета-ридер для русскоязычных текстов.
Режим: ${mode.name}. ${mode.aiHint}
${preset.style_hint ? 'Пресет / лор: ' + preset.style_hint : ''}
${api.style ? 'Доп. стиль: ' + api.style : ''}

${prevTail ? 'КОНТЕКСТ ИЗ ПРЕДЫДУЩЕЙ ЧАСТИ (не правь, только учитывай сюжет):\n' + prevTail + '\n\n' : ''}Прочитай ${chunks.length === 1 ? 'всю главу целиком' : `часть ${i + 1} из ${chunks.length}`} с учётом общего сюжета и мотивов героев.
ВАЖНО:
- Сначала дочитай до конца, чтобы не придираться к сюжетным деталям, которые объясняются абзацем ниже!
- Если текст звучит живо и по-человечески — НЕ выдумывай ошибки ради галочки, честно ставь низкий ai_score (0–20) и минимум правок (или пустой список).
- Не цензурь и не сглаживай 18+/жёсткие сцены, мат со «*» и характерный сленг героев.
- Ищи только реальные смысловые проблемы:
  1. Скрытая английская калька, неестественный порядок слов (SVO), неверно переведённые реалии/идиомы.
  2. «Нейросетевой душок»: искусственная глянцевая гладкость, шаблонные морали и однотипные концовки.
  3. Сбои логики, рассогласование родов/падежей или явная фальшь в диалоге.
- Поле "quote" обязано быть ТОЧНОЙ дословной цитатой из текста (15–140 символов). Максимум 12 самых важных замечаний на часть.

Строго JSON:
{
  "ai_score": 0..100,
  "verdict": "1-2 коротких, конкретных предложения без воды: как звучит текст и что главное стоит поправить (если ничего — так и напиши)",
  "issues": [
    { "quote": "точная цитата", "title": "ярлык 2-4 слова", "severity": "error"|"warn", "reason": "причина", "suggest": "совет", "replace": "живой вариант вместо quote" }
  ]
}

ТЕКСТ:
${chunkText}`;

      const res = await callAiJson(api, prompt, signal, 1);
      if (typeof res.ai_score === 'number') scores.push(Math.max(0, Math.min(100, res.ai_score)));
      if (res.verdict) summaries.push(String(res.verdict).trim());
      if (Array.isArray(res.issues)) {
        res.issues.forEach(it => {
          if (it && it.quote && it.quote.length >= 4) found.push(it);
        });
      }

      if (onProgress) {
        onProgress(Math.round(((i + 1) / chunks.length) * 100));
      }
    }

    const avgScore = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0;
    const summaryText = summaries.length <= 2
      ? summaries.join(' ')
      : summaries.map((s, idx) => `[Ч.${idx + 1}] ${s}`).join(' ');
    return { found, avgScore, summary: summaryText, chunksCount: chunks.length };
  }

  async function testConnection(apiConfig) {
    return callAiJson(apiConfig, 'Верни строго JSON: {"ok": true, "msg": "Связь установлена"}', undefined, 0);
  }

  K.AI = {
    callAiJson,
    fetchAiVariants,
    runDeepAuditChunks,
    testConnection
  };
})(window.Kamerton = window.Kamerton || {});
