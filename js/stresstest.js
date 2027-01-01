/* ==========================================================================
   КАМЕРТОН — СТЕНД СТРЕСС-ТЕСТОВ (js/stresstest.js, Шаг 4.1)
   3 полноценных эталона без нецензурной лексики (чистая проза, сырой перевод,
   10 намеренных ошибок от 1-го лица) + 8 юнит-ловушек фильтров, защиты деталей и reanchor
   + опциональный живой прогон Слоя 2 на подключённом API с отчётом без ключа.
   ========================================================================== */
(function (K) {
  'use strict';

  const BENCHMARKS = [
    {
      id: 'clean_prose',
      title: 'Эталон 1 · Чистая живая проза',
      subtitle: 'Режим «Проза», 3-е лицо · без штампов, кальки и опечаток',
      mode: 'prose',
      opts: { pov: '3rd', yoStrict: true, profanityMode: 'star' },
      text: `К вечеру над Смоленском потянуло сыростью. Кирилл запер мастерскую, сунул связку ключей в карман куртки и спустился по скрипучим ступеням во двор. Лужи у крыльца уже схватились тонкой ледяной коркой.

— Опоздал, — бросила Вера от калитки, не поднимая воротника. — Автобус через семь минут, а ты ещё с рюкзаком возишься.

— Успеем. До остановки три квартала.

Они свернули на узкую улицу вдоль старого кирпичного забора. Фонарь на углу мигал через раз, выхватывая из сумерек мокрые ветки клёнов и припаркованный у обочины синий фургон. Кирилл шёл чуть впереди, стараясь не наступать в грязную кашу у бордюра.

— Ты чертёж забрал? — спросила Вера, догоняя его на переходе.

— В папке, на самом дне. Если завтра утром заказчик снова начнёт торговаться, покажу расчёты и закрою вопрос.

На повороте из-за домов вынырнули жёлтые фары. Вера придержала Кирилла за локоть, и оба ускорили шаг. Двери автобуса раскрылись с усталым шипением, впуская внутрь запах мокрой шерсти и горячего чая из термоса водителя.`
    },
    {
      id: 'raw_translation',
      title: 'Эталон 2 · Сырой перевод + ИИ-слоп',
      subtitle: 'Режим «Перевод», 3-е лицо · кальки, нейроштампы и канцелярит',
      mode: 'translation',
      opts: { pov: '3rd', yoStrict: true, profanityMode: 'star' },
      text: `В воздухе повисло напряжение, и тишина стала оглушительной. Марк сунул руки в свои карманы и принял решение промолчать, в то время как волна раздражения захлестнула его с головой. Это был не просто разговор, а настоящее нарушение его личных границ.

Из угла глаза он бросил взгляд на часы. Дело в том, что встреча является важной, и данный момент требовал выдержки. Он сделал глубокий вдох. Он поправил воротник. Он посмотрел на дверь. Он кивнул своим мыслям.

— Ты в порядке, верно? — спросила Елена, делая паузу у стола.

— Всё нормально, — ответил Марк. — Просто на самом деле я сегодня принял душ и чувствую себя странно. Когда дело доходит до работы, я не могу сказать, что готов к этому, не так ли?

Она бросила взгляд в сторону Марка, и уголки губ дрогнули в тени улыбки. Время словно замерло, пока он смотрел на её лицо и пытался принять ситуацию.`
    },
    {
      id: 'ten_errors',
      title: 'Эталон 3 · 10 намеренных ошибок (1-е лицо)',
      subtitle: 'Режим «Проза», 1-е лицо · типографика/Ё + 5 ошибок грамотности и сбой времени',
      mode: 'prose',
      opts: { pov: '1st', yoStrict: true, profanityMode: 'star' },
      text: `- Ты еще долго собираешься торчать в коридоре? - спросил Андрей, не оборачиваясь.

Я пошел следом за ним, стараясь двигаться быстрее чем обычно. "Еще  шаг — и разберусь на месте", подумал я, хотя внутри всё кипело. В столь тесненных условиях спорить было бессмысленно.

Андрей глубоко вдохнув, открыл тяжёлую дверь и пропустил рыжеволосого стюарда, стоящую у самого порога. Я задеваю плечом об стол и роняю папку, хотя минуту назад спокойно держал её в руках.

Мои зелёные глаза сверкнули холодной яростью, когда я понял, что он тайно мечтает поскорее избавиться от меня по завершению встречи.`
    }
  ];

  function runLocalSuite() {
    const stdPreset = K.Dict.DEFAULT_PRESETS[0];
    const benchmarkResults = [];

    for (const bm of BENCHMARKS) {
      const modeCfg = K.Dict.MODES[bm.mode] || K.Dict.MODES.prose;
      const a = K.Engine.analyzeText(bm.text, modeCfg, stdPreset, bm.opts, new Set(), [], []);
      const liveliness = Math.max(0, 100 - a.stats.aiRisk);
      const cats = new Set(a.issues.map(i => i.category));
      const checks = [];

      if (bm.id === 'clean_prose') {
        checks.push({ name: 'Живость ≥ 88', pass: liveliness >= 88, actual: `${liveliness}/100` });
        checks.push({ name: '0 ошибок типографики/Ё', pass: (a.stats.techGlossaryErrors || 0) === 0, actual: `${a.stats.techGlossaryErrors || 0} ош.` });
        checks.push({ name: '0 ложных следов ИИ', pass: !cats.has('ai'), actual: `${a.issues.filter(i => i.category === 'ai').length} шт.` });
        checks.push({ name: 'Авто-защита имён (Кирилл/Вера/Смоленск)', pass: (a.stats.autoProperNames || []).length >= 2, actual: `${(a.stats.autoProperNames || []).length} им.` });
      } else if (bm.id === 'raw_translation') {
        checks.push({ name: 'Живость ≤ 62 (жёстко отделяет от чистой)', pass: liveliness <= 62, actual: `${liveliness}/100` });
        checks.push({
          name: 'Пойманы следы ИИ + калька + канцелярит',
          pass: cats.has('ai') && cats.has('calque') && cats.has('style'),
          actual: `ai:${a.issues.filter(i => i.category === 'ai').length} calque:${a.issues.filter(i => i.category === 'calque').length} style:${a.issues.filter(i => i.category === 'style').length}`
        });
      } else if (bm.id === 'ten_errors') {
        const topo = K.Manuscript.typography(a.issues);
        const applied = K.Manuscript.changeSet(bm.text, topo, { skipOverlaps: true });
        const afterClean = K.Engine.analyzeText(applied.text, modeCfg, stdPreset, bm.opts, new Set(), [], []);
        const fixedInsideQuotes = applied.text.includes('«Ещё шаг — и разберусь на месте»');
        checks.push({
          name: 'Пойманы автоправки (Ё, тире, кавычки, пробелы ≥ 7)',
          pass: a.stats.autoFixCount >= 7,
          actual: `${a.stats.autoFixCount} авт.`
        });
        checks.push({
          name: 'Авточистка в 1 клик сбрасывает автоправки в 0',
          pass: applied.edits.length >= 7 && afterClean.stats.autoFixCount === 0,
          actual: `испр. ${applied.edits.length}, ост. ${afterClean.stats.autoFixCount}`
        });
        checks.push({
          name: 'Правка «ё» и пробелов работает внутри прямых кавычек',
          pass: fixedInsideQuotes,
          actual: fixedInsideQuotes ? '«Ещё шаг…» ✓' : 'не совпало'
        });
      }

      benchmarkResults.push({
        id: bm.id,
        title: bm.title,
        mode: bm.mode,
        words: a.stats.words,
        liveliness,
        issuesCount: a.issues.length,
        autoFixCount: a.stats.autoFixCount,
        checks,
        pass: checks.every(c => c.pass)
      });
    }

    // 8 синтетических ловушек (фильтры ИИ + защита от урезания >35% + reanchor + makeChunks)
    const unitChecks = [];
    const mockParas = [
      { index: 0, start: 0, text: '— Я, например, рада, что вы не сдались, — женщина невольно повторяет мысли Брайана.' },
      { index: 1, start: 85, text: '— Ты знал что он уехал в 1912 году? —Мне сказали об этом вчера в «Вавилоне».' }
    ];

    // 1. Телепатия со словом «повторяет» НЕ должна отсеиваться фильтром тавтологий
    const povRes = K.AI.verifyAndFilterAuditIssues([
      {
        quote: 'женщина невольно повторяет мысли Брайана',
        kind: 'pov',
        title: 'Телепатия',
        severity: 'warn',
        reason: 'Фраза «женщина невольно повторяет мысли Брайана» нарушает точку зрения.'
      }
    ], mockParas);
    unitChecks.push({
      name: 'Фильтр: «Телепатия» (pov) со словом «повторяет» не вырезается',
      pass: povRes.kept.length === 1 && povRes.dropped.length === 0,
      actual: `kept:${povRes.kept.length}, dropped:${povRes.dropped.length}`
    });

    // 2. Ложная тавтология + несуществующая цитата отсеиваются
    const hallRes = K.AI.verifyAndFilterAuditIssues([
      { quote: 'женщина невольно повторяет мысли Брайана', kind: 'tautology', target_word: 'мысли', title: 'Повтор слова', reason: 'Слово «мысли» повторяется.' },
      { quote: 'выдуманная цитата про салон красоты', kind: 'logic', title: 'Логика', reason: 'Работает в салоне.' }
    ], mockParas);
    unitChecks.push({
      name: 'Фильтр: ложная тавтология и выдуманная цитата отсеиваются',
      pass: hallRes.kept.length === 0 && hallRes.dropped.length === 2,
      actual: `dropped: ${hallRes.dropped.map(d => d.dropReason).join(', ')}`
    });

    // 3. Сверка фактов на падежах
    const fcCase = K.AI.checkFactPreservation('Можешь провести в «Вавилоне».', 'Если что, «Вавилон» свободен.');
    const fcNum = K.AI.checkFactPreservation('Быстрее чем 50 миль.', 'Быстрее, чем раньше.');
    unitChecks.push({
      name: 'Сверка фактов: падеж «Вавилоне→Вавилон» ОК, потеря «50» поймана',
      pass: fcCase.ok === true && fcNum.ok === false && fcNum.missing.includes('50'),
      actual: `падеж:${fcCase.ok ? 'ок' : 'ложный'}, число:${fcNum.ok ? 'пропущено' : 'поймано'}`
    });

    // 4. Фильтр «Правописания»
    const spRes = K.AI.verifyAndFilterSpellingIssues([
      { kind: 'punct', quote: 'Ты знал что он уехал', replace: 'Ты знал, что он уехал', rule: 'придаточное' },
      { kind: 'punct', quote: '—Мне сказали', replace: '— Мне сказали', rule: 'тире' },
      { kind: 'ortho', quote: 'Ты знал что он уехал', replace: 'Ты знал что он уехал', rule: 'noop' },
      { kind: 'punct', quote: 'Ты знал что он уехал', replace: 'Он думал, что ушёл', rule: 'стиль' }
    ], mockParas, { yoStrict: true });
    unitChecks.push({
      name: 'Корректор: пропускает запятую, режет стиль / noop / дубль тире',
      pass: spRes.kept.length === 1 && spRes.dropped.length === 3,
      actual: `kept:${spRes.kept.length}, dropped:${spRes.dropped.length}`
    });

    // 5. makeChunks на гигантском абзаце (10 000 слов) + точный offset
    const giantText = 'Дорога шла через лес. '.repeat(2500) + 'Финальная фраза знал что.';
    const mc = K.AI.makeChunks([{ index: 7, text: giantText }], 3500);
    const reconstructed = mc.chunks.flatMap(c => c.paras.map(p => p.text)).join('');
    const lastChunk = mc.chunks[mc.chunks.length - 1];
    const hitEnd = K.AI.findQuoteInChunk('знал что', lastChunk.paras);
    const expectedPos = giantText.indexOf('знал что');
    unitChecks.push({
      name: 'makeChunks: абзац 10 000 слов без потерь + точный offset конца',
      pass: mc.chunks.length >= 3 && reconstructed === giantText && Boolean(hitEnd && hitEnd.localStart === expectedPos),
      actual: `чанков:${mc.chunks.length}, offset:${hitEnd ? hitEnd.localStart : 'err'}/${expectedPos}`
    });

    // 6. Калибровка статуса аудита при 0 критических ошибок
    const v14 = K.AI.computeAuditVerdict(Array.from({ length: 12 }, () => ({ severity: 'warn' })), 1800);
    unitChecks.push({
      name: 'Статус ИИ-аудита: 0 крит. при 12 заметках не даёт «Нужна редактура»',
      pass: v14.status === 'warn' && v14.label === 'Есть правки',
      actual: `${v14.status} / ${v14.label}`
    });

    // 7. Manuscript.reanchor: сдвиг координат ИИ-находки при правке соседнего слова
    const sampleLine = 'Лев знал что случилось.';
    const sa = K.Engine.analyzeText(sampleLine, K.Dict.MODES.prose, stdPreset, { pov: '3rd', yoStrict: true, profanityMode: 'star' });
    const mockIss = { quote: 'знал что', paraIndex: 0, localStart: 4, localEnd: 12 };
    const chg = K.Manuscript.changeSet(sampleLine, [{ start: 0, end: 3, replace: 'Михаил' }]);
    const shifted = K.Manuscript.reanchor([mockIss], sa.paragraphs, chg.edits);
    const shiftOk = shifted.length === 1 && chg.text.slice(shifted[0].localStart, shifted[0].localEnd) === 'знал что';
    unitChecks.push({
      name: 'Manuscript.reanchor: сдвигает координаты ИИ при правке соседнего слова',
      pass: shiftOk,
      actual: shiftOk ? `4→${shifted[0].localStart} ✓` : 'сбой сдвига'
    });

    // 8. Предупреждение, если ИИ-аудит урезал авторские детали (>35% короче оригинала)
    const detailPara = [{ index: 0, text: 'Он поставил на стол кружку с остывшим чаем, снял очки и долго смотрел на мокрое окно за кирпичной стеной.' }];
    const cutTest = K.AI.verifyAndFilterAuditIssues([
      {
        quote: 'Он поставил на стол кружку с остывшим чаем, снял очки и долго смотрел на мокрое окно за кирпичной стеной.',
        kind: 'ai_gloss',
        title: 'Слишком длинно',
        reason: 'Перегружено деталями',
        replace: 'Он поставил кружку и посмотрел в окно.'
      }
    ], detailPara);
    const cutWarnOk = cutTest.kept.length === 1 && /короче оригинала на \d+%/.test(cutTest.kept[0].factWarning || '');
    const safeCheck = K.AI.checkLengthShrink(
      'Он поставил на стол кружку с остывшим чаем, снял очки и долго смотрел на мокрое окно за кирпичной стеной.',
      'Он поставил остывший чай на стол, снял очки и долго вглядывался в мокрое стекло за кирпичной стеной.'
    );
    unitChecks.push({
      name: 'Защита деталей автора: ловит урезание >35% в replace, не шумит на бережной правке',
      pass: cutWarnOk && !safeCheck.shrunk,
      actual: cutWarnOk && !safeCheck.shrunk ? `поймано (−${cutTest.kept[0].shrinkPct}%) · бережная OK ✓` : `warn:${cutTest.kept[0]?.factWarning || 'нет'}`
    });

    // 9. Тавтология со звёздочкой (*) — слово вроде «бл*стер / бл*стером» не отсеивается как foundCount: 0
    const maskParas = [
      { index: 0, text: 'Этот упрямый бл*стер снова подвёл на самом повороте.' },
      { index: 1, text: '— Выбрось старый бл*стером и возьми нормальный, — буркнул он.' }
    ];
    const maskRes = K.AI.verifyAndFilterAuditIssues([{
      quote: 'Этот упрямый бл*стер снова подвёл на самом повороте.',
      kind: 'tautology',
      target_word: 'бл*стер',
      title: 'Повтор слова',
      reason: 'Слово «бл*стер» повторяется в соседних абзацах.'
    }], maskParas);
    unitChecks.push({
      name: 'Фильтр тавтологий: корректно считает слова со звёздочкой (*) и падежами',
      pass: maskRes.kept.length === 1 && maskRes.dropped.length === 0,
      actual: `kept:${maskRes.kept.length}, dropped:${maskRes.dropped.length}`
    });

    const allBenchPass = benchmarkResults.every(b => b.pass);
    const allUnitsPass = unitChecks.every(u => u.pass);

    return {
      timestamp: new Date().toISOString(),
      pass: allBenchPass && allUnitsPass,
      benchmarks: benchmarkResults,
      units: unitChecks
    };
  }

  async function runLiveAiSuite({ api, signal, onProgress }) {
    if (!api || !api.key) throw new Error('Сначала подключите API-ключ в «ИИ-API».');
    const stdPreset = K.Dict.DEFAULT_PRESETS[0];
    const results = [];
    const totalSteps = 4;
    let step = 0;

    const report = (label) => {
      if (onProgress) onProgress(Math.round((step / totalSteps) * 100), label);
    };

    const getBodyParas = (bm) => {
      const modeCfg = K.Dict.MODES[bm.mode];
      const a = K.Engine.analyzeText(bm.text, modeCfg, stdPreset, bm.opts, new Set(), [], []);
      return a.paragraphs.filter(p => !p.isEmpty && !p.isSceneBreak && !p.isFooterSep && !p.isFooter && !p.isInlineFootnote && !p.isAuthorNote && !p.isChapterHeader && !p.isMetaLine);
    };

    const bmClean = BENCHMARKS[0];
    const cleanParas = getBodyParas(bmClean);
    report(`1/4 · Чистая проза: Правописание (${api.model})...`);
    const cleanSpell = await K.AI.runSpellingCheckChunks({
      bodyParas: cleanParas, mode: K.Dict.MODES[bmClean.mode], preset: stdPreset, opts: bmClean.opts, api, signal
    });
    step++;
    report(`2/4 · Чистая проза: ИИ-аудит (${api.model})...`);
    const cleanAudit = await K.AI.runDeepAuditChunks({
      bodyParas: cleanParas, mode: K.Dict.MODES[bmClean.mode], preset: stdPreset, opts: bmClean.opts, api, signal
    });
    step++;
    const cleanChecks = [
      { name: 'Правописание на чистой прозе ≤ 1 придирки', pass: cleanSpell.found.length <= 1, actual: `${cleanSpell.found.length} шт. (отсеяно ${cleanSpell.droppedCount})` },
      { name: 'ИИ-аудит на чистой прозе: 0 крит. и ≤ 3 замечаний', pass: cleanAudit.verdictMeta.errorCount === 0 && cleanAudit.found.length <= 3, actual: `${cleanAudit.found.length} шт., крит.: ${cleanAudit.verdictMeta.errorCount}, статус: ${cleanAudit.verdictMeta.label}` }
    ];
    results.push({
      id: bmClean.id, title: bmClean.title, pass: cleanChecks.every(c => c.pass), checks: cleanChecks,
      spelling: cleanSpell.found.map(x => ({ kind: x.kind, quote: x.quote, replace: x.replace })),
      audit: cleanAudit.found.map(x => ({ kind: x.kind, severity: x.severity, title: x.title, quote: x.quote })),
      droppedSpell: cleanSpell.droppedCount, droppedAudit: cleanAudit.droppedCount
    });

    const bmRaw = BENCHMARKS[1];
    const rawParas = getBodyParas(bmRaw);
    report(`3/4 · Сырой перевод: ИИ-аудит (${api.model})...`);
    const rawAudit = await K.AI.runDeepAuditChunks({
      bodyParas: rawParas, mode: K.Dict.MODES[bmRaw.mode], preset: stdPreset, opts: bmRaw.opts, api, signal
    });
    step++;
    const rawChecks = [
      { name: 'ИИ-аудит поймал ≥ 3 калек/штампов на сыром переводе', pass: rawAudit.found.length >= 3, actual: `${rawAudit.found.length} шт., статус: ${rawAudit.verdictMeta.label} (отсеяно ${rawAudit.droppedCount})` }
    ];
    results.push({
      id: bmRaw.id, title: bmRaw.title, pass: rawChecks.every(c => c.pass), checks: rawChecks,
      audit: rawAudit.found.map(x => ({ kind: x.kind, severity: x.severity, title: x.title, quote: x.quote })),
      droppedAudit: rawAudit.droppedCount
    });

    const bmTen = BENCHMARKS[2];
    const tenParas = getBodyParas(bmTen);
    report(`4/4 · 10 ошибок (1-е лицо): Правописание (${api.model})...`);
    const tenSpell = await K.AI.runSpellingCheckChunks({
      bodyParas: tenParas, mode: K.Dict.MODES[bmTen.mode], preset: stdPreset, opts: bmTen.opts, api, signal
    });
    step++;
    report('Готово!');

    const expectedHits = [
      { label: 'быстрее чем', re: /быстрее/i },
      { label: 'тесненных', re: /теснен/i },
      { label: 'глубоко вдохнув', re: /вдохнув/i },
      { label: 'стоящую', re: /стоящ/i },
      { label: 'об стол / по завершению', re: /(?:об\s+стол|завершени)/i }
    ];
    const caughtLabels = expectedHits.filter(h => tenSpell.found.some(f => h.re.test(f.quote))).map(h => h.label);
    const tenChecks = [
      { name: 'Корректор поймал ≥ 4 из 5 заложенных ошибок грамотности', pass: caughtLabels.length >= 4, actual: `${caughtLabels.length}/5 (${caughtLabels.join(', ') || 'ни одной'}) · всего ${tenSpell.found.length}` }
    ];
    results.push({
      id: bmTen.id, title: bmTen.title, pass: tenChecks.every(c => c.pass), checks: tenChecks,
      spelling: tenSpell.found.map(x => ({ kind: x.kind, quote: x.quote, replace: x.replace })),
      droppedSpell: tenSpell.droppedCount
    });

    return {
      timestamp: new Date().toISOString(),
      provider: api.provider,
      model: api.model,
      pass: results.every(r => r.pass),
      results
    };
  }

  function formatReportText(localReport, liveReport, secretKey) {
    const payload = {
      kamertonVersion: '4.2.1',
      type: 'stress_test_report',
      local: localReport || null,
      liveAi: liveReport || null
    };
    let json = JSON.stringify(payload, null, 2);
    if (secretKey && secretKey.length >= 6) {
      json = json.split(secretKey).join('[REDACTED_KEY]');
    }
    return `### Отчёт стресс-теста Камертон v4.2.1 (без API-ключа)\n\`\`\`json\n${json}\n\`\`\``;
  }

  K.StressTest = {
    BENCHMARKS,
    runLocalSuite,
    runLiveAiSuite,
    formatReportText
  };
})(window.Kamerton = window.Kamerton || {});
