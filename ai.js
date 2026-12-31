/* ==========================================================================
   КАМЕРТОН — МОДУЛЬ ИИ-API, СЛОЙ 2 (js/ai.js)
   Поддержка Gemini / DeepSeek / OpenRouter: живые варианты, ИИ-аудит чанками,
   проверка соединения (в Приоритете 3 сюда добавится модуль «Правописание»).
   ========================================================================== */
(function (K) {
  'use strict';

  async function callAiJson(apiConfig, promptText, signal) {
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
          generationConfig: { temperature: 0.55, responseMimeType: 'application/json' }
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
          temperature: 0.55,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: 'Отвечай строго валидным JSON без markdown-обёртки.' },
            { role: 'user', content: promptText }
          ]
        }),
        signal
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data?.error?.message || `HTTP ${resp.status}`);
      rawText = data?.choices?.[0]?.message?.content || '';
    }

    if (!rawText) throw new Error('Модель вернула пустой ответ.');
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
    return JSON.parse(cleaned);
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

Предложи 3–4 живых, разных по интонации варианта исправления строго под контекст сцены.
${whole
  ? 'Верни 3 варианта переписанного абзаца целиком (isFullPara: true).'
  : 'Верни варианты замены ТОЛЬКО фрагмента «' + iss.text + '» без поломки падежей и пунктуации. Если лучше перестроить весь абзац — ставь isFullPara: true.'}

Строго JSON:
{ "variants": [ { "text": "вариант", "note": "почему лучше (3-6 слов)", "isFullPara": ${whole} } ] }`;

    const res = await callAiJson(api, prompt);
    if (!Array.isArray(res.variants)) throw new Error('Некорректный формат ответа ИИ.');
    return res.variants;
  }

  async function runDeepAuditChunks({ bodyParas, mode, preset, api, signal, onProgress }) {
    const chunks = [];
    let cur = [], wc = 0;
    for (const p of bodyParas) {
      const c = (p.text.match(/[а-яёА-ЯЁ*]+/g) || []).length;
      if (wc + c > 1400 && cur.length) { chunks.push(cur); cur = [p]; wc = c; }
      else { cur.push(p); wc += c; }
    }
    if (cur.length) chunks.push(cur);

    const found = [], summaries = [], scores = [];
    for (let i = 0; i < chunks.length; i++) {
      if (onProgress) {
        onProgress(
          Math.round(((i + 0.3) / chunks.length) * 100),
          `ИИ-аудит (${api.model}): часть ${i + 1} из ${chunks.length}...`
        );
      }

      const chunkText = chunks[i].map(p => p.text).join('\n\n');
      const prompt = `Ты — строгий литературный редактор и эксперт по выявлению «нейросетевого душка» в русском тексте.
Режим: ${mode.name}. ${mode.aiHint}
${preset.style_hint ? 'Пресет: ' + preset.style_hint : ''}
${api.style ? 'Доп. стиль: ' + api.style : ''}

Проверь отрывок (${i + 1}/${chunks.length}). Ищи только реальные смысловые проблемы, которые не ловят простые словари:
1. Скрытая английская калька и деревянный порядок слов (SVO).
2. «Нейросетевой душок»: искусственная гладкость, шаблонные переходы и концовки.
3. Фальшивые диалоги, сбои логики или тона.
Если отрывок звучит живо и по-человечески — честно ставь низкий ai_score (0–20) и минимум правок.
Поле "quote" обязано быть точной дословной цитатой из текста (15–140 символов).

Строго JSON:
{
  "ai_score": 0..100,
  "verdict": "1-2 коротких предложения: похож ли отрывок на живого автора или на ИИ и почему",
  "issues": [
    { "quote": "точная цитата", "title": "ярлык 2-4 слова", "severity": "error"|"warn", "reason": "причина", "suggest": "совет", "replace": "живой вариант вместо quote" }
  ]
}

ТЕКСТ:
${chunkText}`;

      const res = await callAiJson(api, prompt, signal);
      if (typeof res.ai_score === 'number') scores.push(res.ai_score);
      if (res.verdict) summaries.push(res.verdict);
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
    return { found, avgScore, summary: summaries.join(' ') };
  }

  async function testConnection(apiConfig) {
    return callAiJson(apiConfig, 'Верни строго JSON: {"ok": true, "msg": "Связь установлена"}');
  }

  K.AI = {
    callAiJson,
    fetchAiVariants,
    runDeepAuditChunks,
    testConnection
  };
})(window.Kamerton = window.Kamerton || {});