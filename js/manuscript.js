/* ==========================================================================
   КАМЕРТОН — КООРДИНАТЫ, АВТОЧИСТКА И ЖУРНАЛ ПРАВОК (js/manuscript.js)
   Шаг 4.1: точное применение правок, правка внутри кавычек, сдвиг координат
   ИИ-находок (reanchor) без потери контекста и формат журнала «Было → Стало».
   ========================================================================== */
(function (K) {
  'use strict';

  function changeSet(text, items, options = {}) {
    const skipOverlaps = Boolean(options.skipOverlaps);
    const edits = [];
    let cursor = 0;
    const parts = [];
    const sorted = [...items].sort((a, b) => a.start - b.start || a.end - b.end);

    for (const item of sorted) {
      const { start, end, replace, paraDisplayNum } = item;
      if (typeof start !== 'number' || typeof end !== 'number' || end < start || end > text.length || typeof replace !== 'string') {
        if (skipOverlaps) continue;
        throw new Error('Координаты правки устарели. Запустите проверку заново.');
      }
      if (start < cursor) {
        if (skipOverlaps) continue;
        throw new Error('Фрагменты пересекаются или устарели. Запустите проверку заново.');
      }
      const before = text.slice(start, end);
      if (replace === before) continue;
      edits.push({ start, end, before, after: replace, paragraph: paraDisplayNum });
      parts.push(text.slice(cursor, start), replace);
      cursor = end;
    }
    parts.push(text.slice(cursor));
    return { text: parts.join(''), edits };
  }

  function typography(issues) {
    const fixes = [];
    for (const item of issues) {
      if (!item.autoFix || item.isParaLevel || item.replace === undefined) continue;
      // Разбиваем прямые кавычки на открывающую и закрывающую, чтобы за 1 клик
      // чинить также «ё», тире и лишние пробелы ВНУТРИ цитаты.
      if (item.text && item.text.startsWith('"') && item.text.endsWith('"') && item.replace.startsWith('«') && item.replace.endsWith('»')) {
        fixes.push(
          { ...item, end: item.start + 1, text: '"', replace: '«' },
          { ...item, start: item.end - 1, text: '"', replace: '»' }
        );
      } else {
        fixes.push(item);
      }
    }
    return fixes;
  }

  // Сдвигаем координаты оставшихся ИИ-находок в том же абзаце после правки.
  // Исправленная или задетая находка удаляется и больше не перепрыгивает в другую сцену.
  function reanchor(issues, paragraphs, edits) {
    if (!Array.isArray(issues) || !issues.length) return [];
    if (edits.some(e => e.before.includes('\n') || e.after.includes('\n'))) return [];
    return issues.flatMap(issue => {
      const p = paragraphs[issue.paraIndex];
      if (!p || typeof issue.localStart !== 'number' || typeof issue.localEnd !== 'number') return [];
      if (p.text.slice(issue.localStart, issue.localEnd) !== issue.quote) return [];
      const absStart = p.start + issue.localStart;
      const absEnd = p.start + issue.localEnd;
      let delta = 0;
      for (const e of edits) {
        if (e.start >= absEnd) break;
        if (e.end > absStart) return []; // Правка задела саму находку — снимаем её
        if (e.start >= p.start) delta += e.after.length - e.before.length;
      }
      return [{ ...issue, localStart: issue.localStart + delta, localEnd: issue.localEnd + delta }];
    });
  }

  function describe(edit) {
    const trimLong = (s) => {
      if (!s) return '∅';
      const vis = s.replace(/^ +| +$/g, m => '·'.repeat(m.length)).replace(/\n/g, '↵');
      return vis.length > 90 ? vis.slice(0, 88) + '…' : vis;
    };
    const loc = edit.paragraph ? `Абз. ${edit.paragraph} · ` : '';
    const src = edit.source ? `${edit.source} · ` : '';
    return `${loc}${src}${trimLong(edit.before)} → ${trimLong(edit.after)}`;
  }

  K.Manuscript = {
    changeSet,
    typography,
    reanchor,
    describe
  };
})(window.Kamerton = window.Kamerton || {});
