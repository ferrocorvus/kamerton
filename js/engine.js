/* ==========================================================================
   КАМЕРТОН — ЛОКАЛЬНЫЙ ДВИЖОК АНАЛИЗА, СЛОЙ 1 (js/engine.js)
   Стеммер, парсеры .fb2/.docx, разбивка на реплики/предложения и analyzeText.
   ========================================================================== */
(function (K) {
  'use strict';

  const {
    YO_HARD_MAP,
    YO_ADJ_PATTERNS,
    YO_HOMONYMS,
    PHYSICAL_HEAT_RE,
    STOP_WORDS,
    GERUND_RE,
    AI_CLICHES,
    PSYCHO_GLOSS_RE,
    KANCELYARIT,
    PULP_CLICHES,
    ANACHRONISMS_RE,
    DRAMATIC_TAGS_RE,
    AI_LIT_RE,
    GRAY_NOISE_RE,
    SPATIAL_RE,
    SENSORY_RE,
    WARMTH_RE,
    HOT_RE,
    RESTLESS_RE,
    ACTION_CALQUES,
    EXCESS_POSS_RE,
    EXCESS_POSS_HIS_RE,
    TAG_Q_RE,
    DEMO_RE,
    EPITHET_RE,
    FINE_RE,
    IMPERIAL_RE,
    PARTICIPLE_RE,
    PROFANITY_WHITELIST,
    BROKEN_PROFANITY_MAP,
    PROFANITY_RULES,
    STEM_PROTECT
  } = K.Dict;

  /* ==========================================================================
     3. STEMMER, UTILITIES, PURE-JS DOCX & FB2 IMPORTER
     ========================================================================== */
  function stemRu(word) {
    let w = word.toLowerCase().replace(/ё/g, 'е');
    if (STEM_PROTECT[w]) return STEM_PROTECT[w];
    if (w.length < 4) return w;
    const rvMatch = w.match(/^(.*?[аеиоуыэюя])(.*)$/);
    if (!rvMatch) return w;
    const start = rvMatch[1];
    let rv = rvMatch[2];
    if (!rv) return w;
    const rep = (s, r) => { const n = s.replace(r, ''); return [n, n !== s]; };
    let ch = false;
    [rv, ch] = rep(rv, /(ивши|ившись|ывши|ывшись|(?<=[ая])(вши|вшись|в))$/);
    if (!ch) {
      [rv] = rep(rv, /(с[яь])$/);
      let adj = false;
      [rv, adj] = rep(rv, /(ее|ие|ые|ое|ими|ыми|ей|ий|ый|ой|ем|им|ым|ом|его|ого|ему|ому|их|ых|ую|юю|ая|яя|ою|ею)$/);
      if (adj) [rv] = rep(rv, /(ивш|ывш|ующ|(?<=[ая])(ем|нн|вш|ющ|щ))$/);
      else {
        let vb = false;
        [rv, vb] = rep(rv, /(ила|ыла|ена|ейте|уйте|ите|или|ыли|ей|уй|ил|ыл|им|ым|ен|ило|ыло|ено|ят|ует|уют|ит|ыт|ены|ить|ыть|ишь|ую|ю|(?<=[ая])(ла|на|ете|йте|ли|й|л|ем|н|ло|но|ет|ют|ны|ть|ешь|нно))$/);
        if (!vb) [rv] = rep(rv, /(а|ев|ов|ие|ье|е|иями|ями|ами|еи|ии|и|ией|ей|ой|ий|й|иям|ям|ием|ем|ам|ом|о|у|ах|иях|ях|ы|ь|ию|ью|ю|ия|ья|я)$/);
      }
    }
    return start + rv.replace(/и$/, '').replace(/(ейш|ейше)$/, '').replace(/нн$/, 'н').replace(/ь$/, '');
  }

  const CYR_RE = /[а-яёА-ЯЁ*]/;
  const isWordChar = (c) => (c ? CYR_RE.test(c) : false);
  const escapeHtml = (s) => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function preserveCase(orig, repl) {
    if (!orig || !repl) return repl;
    const letters = orig.replace(/[^а-яёА-ЯЁa-zA-Z]/g, '');
    if (letters.length > 1 && letters === letters.toUpperCase()) return repl.toUpperCase();
    if (letters.length > 0 && letters[0] === letters[0].toUpperCase() && letters[0] !== letters[0].toLowerCase()) {
      return repl[0].toUpperCase() + repl.slice(1);
    }
    return repl;
  }

  function findBounded(text, regex) {
    const res = [];
    const re = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : regex.flags + 'g');
    let m;
    while ((m = re.exec(text)) !== null) {
      const start = m.index, end = start + m[0].length;
      if (!isWordChar(start > 0 ? text[start - 1] : '') && !isWordChar(end < text.length ? text[end] : '')) {
        res.push({ start, end, text: m[0], match: m });
      }
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    return res;
  }

  // Авто-декодер кодировки для .fb2 / .txt (UTF-8 + Windows-1251 для русских книг)
  function decodeTextAuto(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
      return new TextDecoder('utf-8').decode(bytes.subarray(3));
    }
    let headAscii = '';
    for (let i = 0; i < Math.min(256, bytes.length); i++) headAscii += String.fromCharCode(bytes[i]);
    const encMatch = headAscii.match(/encoding\s*=\s*["']([^"']+)["']/i);
    if (encMatch) {
      const enc = encMatch[1].toLowerCase().trim();
      if (enc.includes('1251') || enc.includes('cp1251')) {
        try { return new TextDecoder('windows-1251').decode(bytes); } catch (e) {}
      }
      if (enc.includes('koi8')) {
        try { return new TextDecoder('koi8-r').decode(bytes); } catch (e) {}
      }
    }
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (e) {
      try { return new TextDecoder('windows-1251').decode(bytes); } catch (e2) {}
      return new TextDecoder('utf-8').decode(bytes);
    }
  }

  // Pure-JS FB2 parser (устойчив к битым XML-сущностям и старым книгам в Windows-1251)
  function parseFb2Xml(xmlText) {
    let doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    const hasErr = doc.querySelector('parsererror');
    let bodies = hasErr ? [] : Array.from(doc.querySelectorAll('body'));
    if (!bodies.length) {
      const cleaned = xmlText.replace(/<\?xml[^>]*\?>/i, '');
      doc = new DOMParser().parseFromString(cleaned, 'text/html');
      bodies = Array.from(doc.querySelectorAll('body > body, fictionbook > body, body'));
      if (!bodies.length && doc.body) bodies = [doc.body];
    }
    if (!bodies.length) return xmlText;

    const lines = [];
    const walkContainer = (root) => {
      root.querySelectorAll('title, subtitle, p, empty-line, v').forEach(node => {
        const tag = node.tagName.toLowerCase();
        if (tag === 'empty-line') { lines.push(''); return; }
        if (tag === 'p' && node.parentElement && node.parentElement.tagName.toLowerCase() === 'title') return;
        if (node.closest('description, binary')) return;
        const txt = node.textContent.replace(/\s+/g, ' ').trim();
        if (!txt) return;
        if (tag === 'title') lines.push(`**${txt}**`);
        else lines.push(txt);
      });
    };

    const isNotes = b => ['notes', 'comments'].includes((b.getAttribute('name') || '').toLowerCase());
    const noteLines = [];
    const ids = new Map();
    for (const notes of bodies.filter(isNotes)) {
      const sections = Array.from(notes.querySelectorAll('section')).filter(n => !n.querySelector('section'));
      if (!sections.length) sections.push(notes);
      for (const section of sections) {
        const label = section.querySelector('title')?.textContent.trim() || '';
        const number = label.match(/^\D*(\d+)\D*$/)?.[1] || String(noteLines.length + 1);
        const content = Array.from(section.querySelectorAll('p, v'))
          .filter(n => !n.closest('title'))
          .map(n => n.textContent.trim())
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (!content) continue;
        if (section.id) ids.set('#' + section.id, number);
        const title = label && !/^\D*\d+\D*$/.test(label) ? label + ' ' : '';
        noteLines.push(`[${number}] ${title}${content}`);
      }
    }
    const mainBodies = bodies.filter(b => !isNotes(b));
    for (const body of (mainBodies.length ? mainBodies : [bodies[0]])) {
      for (const a of body.querySelectorAll('a')) {
        // Фикс для HTML-фолбэка: в text/html атрибут l:href не разбивается по namespace
        const hrefAttr = Array.from(a.attributes).find(attr => attr.localName === 'href' || attr.name.toLowerCase().endsWith(':href'));
        const href = hrefAttr ? hrefAttr.value : '';
        if (ids.has(href)) a.textContent = '[' + ids.get(href) + ']';
      }
      walkContainer(body);
    }
    if (noteLines.length) {
      lines.push('---');
      lines.push(...noteLines);
    }
    const result = lines.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
    return result || xmlText;
  }

  // Pure-JS DOCX extractor (uses browser native DecompressionStream — zero external libs!)
  async function extractDocxText(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const bytes = new Uint8Array(arrayBuffer);
    // Locate End of Central Directory (0x06054b50)
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd === -1) throw new Error('Файл не похож на корректный .docx');
    const cdOffset = view.getUint32(eocd + 16, true);
    const cdCount = view.getUint16(eocd + 10, true);
    const dec = new TextDecoder('utf-8');
    let ptr = cdOffset;
    const parts = new Map();

    for (let i = 0; i < cdCount; i++) {
      if (view.getUint32(ptr, true) !== 0x02014b50) break;
      const compMethod = view.getUint16(ptr + 10, true);
      const compSize = view.getUint32(ptr + 20, true);
      const nameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localOffset = view.getUint32(ptr + 42, true);
      const name = dec.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
      ptr += 46 + nameLen + extraLen + commentLen;

      if (['word/document.xml', 'word/footnotes.xml', 'word/endnotes.xml'].includes(name)) {
        let docXmlBytes;
        const lNameLen = view.getUint16(localOffset + 26, true);
        const lExtraLen = view.getUint16(localOffset + 28, true);
        const dataStart = localOffset + 30 + lNameLen + lExtraLen;
        const compressed = bytes.subarray(dataStart, dataStart + compSize);
        if (compMethod === 0) {
          docXmlBytes = compressed;
        } else if (compMethod === 8 && typeof DecompressionStream !== 'undefined') {
          const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
          docXmlBytes = new Uint8Array(await new Response(stream).arrayBuffer());
        } else {
          throw new Error('Ваш браузер не поддерживает распаковку этого .docx — сохраните файл как .txt');
        }
        const doc = new DOMParser().parseFromString(dec.decode(docXmlBytes), 'application/xml');
        if (doc.querySelector('parsererror')) throw new Error('Повреждён документ Word');
        parts.set(name, doc);
      }
    }
    const xmlDoc = parts.get('word/document.xml');
    if (!xmlDoc) throw new Error('Внутри .docx не найден текст (word/document.xml)');
    const getId = element => element.getAttributeNS(element.namespaceURI, 'id') || element.getAttribute('w:id') || element.getAttribute('id');
    const definitions = new Map();
    const references = new Map();
    for (const kind of ['footnote', 'endnote']) {
      const doc = parts.get(`word/${kind}s.xml`);
      if (!doc) continue;
      for (const item of doc.getElementsByTagNameNS('*', kind)) {
        const body = Array.from(item.getElementsByTagNameNS('*', 'p'), para =>
          Array.from(para.getElementsByTagNameNS('*', 't'), t => t.textContent).join('')
        ).join(' ').trim();
        if (body) definitions.set(kind + getId(item), body);
      }
    }
    const paras = [];
    const pNodes = xmlDoc.getElementsByTagNameNS('*', 'p');
    for (let i = 0; i < pNodes.length; i++) {
      let line = '';
      for (const node of pNodes[i].getElementsByTagNameNS('*', '*')) {
        if (node.localName === 't') line += node.textContent || '';
        else if (node.localName === 'tab') line += '\t';
        else if (node.localName === 'br' || node.localName === 'cr') line += '\n';
        else if (node.localName === 'footnoteReference' || node.localName === 'endnoteReference') {
          const key = node.localName.replace('Reference', '') + getId(node);
          if (!references.has(key)) references.set(key, references.size + 1);
          line += `[${references.get(key)}]`;
        }
      }
      paras.push(line);
    }
    const notes = [];
    for (const [key, index] of references) {
      if (definitions.has(key)) notes.push(`[${index}] ${definitions.get(key)}`);
    }
    if (notes.length) paras.push('---', ...notes);
    return paras.join('\n');
  }

  /* ==========================================================================
     4. SPAN PARSER & SENTENCE SPLITTER
     ========================================================================== */
  function parseParagraphSpans(paraText) {
    const trimmed = paraText.trimStart();
    const spans = [];
    if (/^[—–-]\s*/.test(trimmed) && /^[—–-](?:\s+|[А-ЯЁ])/.test(trimmed)) {
      const sepRe = /([,.!?…])\s+[—–-]\s+/g;
      let lastIdx = 0, isDlg = true, m;
      while ((m = sepRe.exec(paraText)) !== null) {
        const segEnd = m.index + m[1].length;
        spans.push({ start: lastIdx, end: segEnd, type: isDlg ? 'dialogue' : 'narration' });
        lastIdx = m.index + m[0].length;
        isDlg = !isDlg;
      }
      if (lastIdx < paraText.length) spans.push({ start: lastIdx, end: paraText.length, type: isDlg ? 'dialogue' : 'narration' });
      return spans;
    }
    // Прямая речь, вклеенная после двоеточия (например, «говорит: — Привет»)
    const colM = paraText.match(/:\s+[—–-]\s*/);
    if (colM) {
      const colStart = colM.index;
      const speechStart = colStart + colM[0].length;
      spans.push({ start: 0, end: colStart + 1, type: 'narration' });
      const sepRe = /([,.!?…])\s+[—–-]\s+/g;
      const tail = paraText.slice(speechStart);
      let lastIdx = speechStart, isDlg = true, m;
      while ((m = sepRe.exec(tail)) !== null) {
        const absStart = speechStart + m.index;
        const segEnd = absStart + m[1].length;
        spans.push({ start: lastIdx, end: segEnd, type: isDlg ? 'dialogue' : 'narration' });
        lastIdx = absStart + m[0].length;
        isDlg = !isDlg;
      }
      if (lastIdx < paraText.length) spans.push({ start: lastIdx, end: paraText.length, type: isDlg ? 'dialogue' : 'narration' });
      return spans;
    }
    const qRe = /«[^»]+»/g;
    let lastIdx = 0, qm;
    while ((qm = qRe.exec(paraText)) !== null) {
      if (qm.index > lastIdx) spans.push({ start: lastIdx, end: qm.index, type: 'narration' });
      spans.push({ start: qm.index, end: qm.index + qm[0].length, type: 'dialogue' });
      lastIdx = qm.index + qm[0].length;
    }
    if (lastIdx < paraText.length) spans.push({ start: lastIdx, end: paraText.length, type: 'narration' });
    return spans.length ? spans : [{ start: 0, end: paraText.length, type: 'narration' }];
  }

  function getSpanTypeAt(spans, offset) {
    for (const sp of spans) if (offset >= sp.start && offset < sp.end) return sp.type;
    return 'narration';
  }

  function splitSentences(text) {
    const masked = text
      .replace(/(\d)\.(\d)/g, '$1_$2')
      .replace(/(прим|гл|стр|ориг|досл|рис|ср|см|др|пр|т\.?\s*д|т\.?\s*п|т\.?\s*е|и\s+т\.?\s*д)\./gi, m => m.slice(0, -1) + '_');
    const sents = [];
    const re = /[^.!?…]+(?:[.!?…]+|$)/g;
    let m;
    while ((m = re.exec(masked)) !== null) {
      const raw = text.slice(m.index, m.index + m[0].length);
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const words = trimmed.match(/[а-яёА-ЯЁ*]+(?:-[а-яёА-ЯЁ*]+)*/g) || [];
      if (!words.length) continue;
      const start = m.index + (raw.length - raw.trimStart().length);
      sents.push({ text: trimmed, start, end: start + trimmed.length, words, wordCount: words.length, firstWord: words[0].toLowerCase() });
    }
    return sents;
  }

  function checkYoHard(raw) {
    const l = raw.toLowerCase();
    if (YO_HARD_MAP[l]) return preserveCase(raw, YO_HARD_MAP[l]);
    for (const p of YO_ADJ_PATTERNS) {
      const m = l.match(p.re);
      if (m) return preserveCase(raw, p.repl + m[2]);
    }
    return null;
  }

  // Инспектор обсценной лексики — 3 режима: 'star' | 'ban' | 'off' (Приоритет 2, Шаг 2.2)
  const BAD_CONSONANT_STAR_PATTERNS = [
    { re: /^(?:на|по|о|а|ни|не|до|за|от|под|при|раз|рас|вы|в|с|у|пере|про)?\*у(?:й[а-яё]*|[её][а-яё]*|я[а-яё]*|и[а-яё]*)$/i, fix: (w) => w.replace('*у', 'х*') },
    { re: /^(?:на|по|ни|не|до)?ху\*$/i, fix: (w) => w.slice(0, -2) + '*й' },
    { re: /^(?:про|вы|на|по|от|раз)?(?:б\*я|\*ля)(?:д[а-яё]*|т[ьъ]?|)$/i, fix: (w) => w.replace(/(?:б\*я|\*ля)/i, 'бл*') },
    { re: /^(?:про|вы|на|по|от|раз)?бля\*([а-яё]*)$/i, fix: (w) => w.replace(/бля\*/i, 'бл*д') },
    { re: /^([а-яё]{0,6})(?:пи\*д|пиз\*|\*изд)([а-яё]*)$/i, fix: (w) => w.replace(/(?:пи\*д|пиз\*|\*изд)/i, 'п*зд') },
    {
      re: /^((?:[а-яё]{0,6}[ъь]|за|на|по|про|при|до|вы|у|пере|не|долбо|мозго|осто)?)([её])\*([ауеёилнст][а-яё]*)$/i,
      fix: (w) => w.replace(/([её])\*([ауеёилнст])/i, (_, v1, next) => /[ауеёи]/i.test(next) ? v1 + 'б*' : '*б' + next)
    }
  ];

  const MULTI_STAR_HINTS = [
    { re: /^х\*\*$/i, fix: 'х*й' },
    { re: /^нах\*\*$/i, fix: 'нах*й' },
    { re: /^пох\*\*$/i, fix: 'пох*й' },
    { re: /^б\*+ск([а-яё]*)$/i, fix: (m) => 'бл*дск' + m[1] },
    { re: /^бл\*+ск([а-яё]*)$/i, fix: (m) => 'бл*дск' + m[1] },
    { re: /^бл\*+[ьъ]?$/i, fix: 'бл*дь' },
    { re: /^п\*+дец$/i, fix: 'п*здец' },
    { re: /^п\*+зд\*+ц$/i, fix: 'п*здец' },
    { re: /^п\*+да$/i, fix: 'п*зда' },
    { re: /^е\*+ть$/i, fix: 'еб*ть' },
    { re: /^еб\*+ь$/i, fix: 'еб*ть' }
  ];

  function isOpenProfanity(lw) {
    if (PROFANITY_WHITELIST.has(lw)) return false;
    return PROFANITY_RULES.openBlya.test(lw)
      || PROFANITY_RULES.openHuy.test(lw)
      || PROFANITY_RULES.openPizd.test(lw)
      || PROFANITY_RULES.openYob.test(lw);
  }

  function isValidStarredProfanity(lw) {
    return PROFANITY_RULES.starValidBlya.test(lw)
      || PROFANITY_RULES.starValidHuy.test(lw)
      || PROFANITY_RULES.starValidPizd.test(lw)
      || PROFANITY_RULES.starValidYob.test(lw);
  }

  function suggestStarForOpen(raw) {
    const lw = raw.toLowerCase();
    const rawChips = [];
    if (PROFANITY_RULES.openBlya.test(lw)) {
      const idx = lw.indexOf('бля');
      if (idx !== -1) rawChips.push(lw.slice(0, idx) + 'бл*' + lw.slice(idx + 3));
    } else if (PROFANITY_RULES.openPizd.test(lw)) {
      const idx = lw.indexOf('пизд');
      if (idx !== -1) rawChips.push(lw.slice(0, idx) + 'п*зд' + lw.slice(idx + 4));
    } else if (PROFANITY_RULES.openHuy.test(lw)) {
      const m = lw.match(/ху(?=[йеёяию])/);
      if (m) rawChips.push(lw.slice(0, m.index) + 'х*' + lw.slice(m.index + 2));
    } else if (PROFANITY_RULES.openYob.test(lw)) {
      const mPref = lw.match(/^((?:в|с|об|от|под|раз|из|пред)[ъь]|за|на|по|про|при|до|вы|у|пере|не|о|недо|полу|само|мозго|долбо|козло|осто|зло|мудо|хуе|скоро|голово)([её])б([ауеёиоыяю])?(.*)$/);
      if (mPref) {
        const [, pref, v1, v2 = '', rest] = mPref;
        if (v2) {
          if (/[ъь]$/.test(pref)) {
            rawChips.push(pref + '*б' + v2 + rest);
            rawChips.push(pref + v1 + 'б*' + rest);
          } else {
            rawChips.push(pref + v1 + 'б*' + rest);
            rawChips.push(pref + '*б' + v2 + rest);
          }
        } else {
          rawChips.push(pref + '*б' + rest);
        }
      } else {
        const m = lw.match(/^([её])б([ауеёиоыяю])?(.*)$/);
        if (m) {
          const [, v1, v2 = '', rest] = m;
          if (v2) {
            rawChips.push(v1 + 'б*' + rest);
            rawChips.push('*б' + v2 + rest);
          } else {
            rawChips.push('*б' + rest);
          }
        }
      }
    }
    const seen = new Set(), out = [];
    for (const c of rawChips) {
      const pc = preserveCase(raw, c);
      if (!seen.has(pc)) { seen.add(pc); out.push(pc); }
    }
    return out;
  }

  function suggestFixForMultiStar(raw) {
    const lw = raw.toLowerCase();
    for (const h of MULTI_STAR_HINTS) {
      const m = lw.match(h.re);
      if (m) {
        const res = typeof h.fix === 'function' ? h.fix(m) : h.fix;
        return [preserveCase(raw, res)];
      }
    }
    return [];
  }

  function checkProfanityToken(raw, mode) {
    if (mode === 'off') return null;

    // Аккуратно отделяем внешние маркеры Markdown-курсива/жирного (*слово*, **текст**)
    let token = raw;
    let leadOff = 0;
    const outerMatch = raw.match(/^(\*+)([а-яёА-ЯЁ]+)(\*+)$/);
    if (outerMatch) {
      token = outerMatch[2];
      leadOff = outerMatch[1].length;
    } else {
      const leadOnly = raw.match(/^(\*+)([а-яёА-ЯЁ]+)$/);
      if (leadOnly && !PROFANITY_RULES.starValidYob.test(raw.toLowerCase()) && !BAD_CONSONANT_STAR_PATTERNS.some(p => p.re.test(raw.toLowerCase())) && !PROFANITY_RULES.edgeMultiStar.test(raw.toLowerCase())) {
        token = leadOnly[2];
        leadOff = leadOnly[1].length;
      } else {
        const trailOnly = raw.match(/^([а-яёА-ЯЁ]+)(\*+)$/);
        if (trailOnly && !PROFANITY_RULES.starValidBlya.test(raw.toLowerCase()) && !BAD_CONSONANT_STAR_PATTERNS.some(p => p.re.test(raw.toLowerCase())) && !PROFANITY_RULES.edgeMultiStar.test(raw.toLowerCase())) {
          token = trailOnly[1];
          leadOff = 0;
        }
      }
    }

    const lw = token.toLowerCase();
    const starCount = (lw.match(/\*/g) || []).length;

    // Случай 1: в слове есть звёздочка(и)
    if (starCount > 0) {
      const hasInnerStar = /[а-яё]\*+[а-яё]/.test(lw);
      if (starCount > 1) {
        if (!hasInnerStar && !PROFANITY_RULES.edgeMultiStar.test(lw)) return null;
        const chips = mode === 'star' ? suggestFixForMultiStar(token) : [];
        return {
          leadOff, text: token,
          shortTitle: `Звёздочки («${token}»)`,
          reason: mode === 'ban'
            ? 'Замаскированная обсценная лексика (включён режим без мата).'
            : 'Больше одной «*» в слове: по редакционному стандарту заменяется ровно одна гласная в корне.',
          suggest: mode === 'ban'
            ? 'Уберите мат или замените литературным аналогом.'
            : (chips.length ? `Замените ровно одну гласную на «*», например: «${chips[0]}».` : 'Оставьте ровно одну «*» на месте гласной, сохраняя длину слова.'),
          replace: chips[0],
          chips
        };
      }

      // Ровно 1 звёздочка
      if (isValidStarredProfanity(lw)) {
        if (mode === 'ban') {
          return {
            leadOff, text: token,
            shortTitle: `Мат со «*» («${token}»)`,
            reason: 'Обсценная лексика со звёздочкой запрещена в выбранном режиме («Мат: запрещён»).',
            suggest: 'Уберите слово или подберите литературный экспрессивный аналог.',
            chips: []
          };
        }
        return null; // В режиме 'star' корректная 1-звёздочная маскировка полностью разрешена!
      }

      // 1 звёздочка, но стоит на согласной (ху*, *уй, б*ядь, пи*дец, е*ать)
      for (const p of BAD_CONSONANT_STAR_PATTERNS) {
        if (p.re.test(lw)) {
          const fixed = preserveCase(token, p.fix(lw));
          return {
            leadOff, text: token,
            shortTitle: mode === 'ban' ? `Мат («${token}»)` : `«*» не на гласной («${token}»)`,
            reason: mode === 'ban'
              ? 'Обсценная лексика запрещена в выбранном режиме.'
              : 'Звёздочка стоит на месте согласной. По стандарту площадок заменяют ровно одну гласную в корне.',
            suggest: mode === 'ban'
              ? 'Замените на литературный экспрессивный аналог.'
              : `Корректное оформление: «${fixed}».`,
            replace: mode === 'star' ? fixed : undefined,
            chips: mode === 'star' ? [fixed] : []
          };
        }
      }
      return null;
    }

    // Случай 2: битый корень (выпали буквы или лишняя согласная: блдский, пздц, ебнать, нахй)
    if (BROKEN_PROFANITY_MAP[lw]) {
      const fixed = preserveCase(token, BROKEN_PROFANITY_MAP[lw]);
      return {
        leadOff, text: token,
        shortTitle: `Битый корень («${token}»)`,
        reason: mode === 'ban'
          ? 'Искажённый матерный корень (включён режим без мата).'
          : 'Потеряны буквы или добавлена лишняя согласная в корне мата. Длина слова со «*» должна совпадать с оригиналом.',
        suggest: mode === 'ban'
          ? 'Уберите слово или замените на литературный аналог.'
          : `Исправить по стандарту: «${fixed}».`,
        replace: mode === 'star' ? fixed : undefined,
        chips: mode === 'star' ? [fixed] : []
      };
    }

    // Случай 3: открытый мат без звёздочки
    if (isOpenProfanity(lw)) {
      const chips = mode === 'star' ? suggestStarForOpen(token) : [];
      return {
        leadOff, text: token,
        shortTitle: mode === 'ban' ? `Мат («${token}»)` : `Открытый мат («${token}»)`,
        reason: mode === 'ban'
          ? 'Обсценная лексика запрещена в выбранном режиме («Мат: запрещён»).'
          : 'Открытый мат без звёздочки. По стандарту площадок нужно заменить ровно одну гласную в корне на «*».',
        suggest: mode === 'ban'
          ? 'Замените на литературный экспрессивный аналог.'
          : (chips.length ? `Замаскировать одной «*»: «${chips[0]}».` : 'Замените одну гласную в корне на «*».'),
        replace: chips[0],
        chips
      };
    }

    return null;
  }


  // Авто-детектор имён собственных с заглавной буквы (Приоритет 2, Шаг 2.1)
  const TITLE_CASE_RE = /^[А-ЯЁ][а-яё]{2,}$/;

  function isTitleCaseWord(word) {
    return TITLE_CASE_RE.test(word);
  }

  function isMidSentenceCap(sentText, matchIndex) {
    if (matchIndex <= 0) return false;
    const before = sentText.slice(0, matchIndex);
    // Перед словом обязательно должно быть хотя бы одно слово или цифра в этом же предложении
    if (!/[а-яёА-ЯЁa-zA-Z0-9]/.test(before)) return false;
    // Вторая часть составного имени через дефис (Сент-Джеймс, Нью-Йорк, Жан-Поль)
    if (/[а-яёА-ЯЁ]-$/.test(before)) return true;

    const trimmed = before.trimEnd();
    const lastCh = trimmed.slice(-1);
    // После конца фразы, двоеточия или открывающей скобки заглавная может быть обычным словом
    if (/[.!?…:(\[]/.test(lastCh)) return false;
    // После открывающих кавычек считаем именем, только если перед ними НЕ двоеточие (т.е. «Старбакс», а не прямая речь: «Стой!»)
    if (lastCh === '«' || lastCh === '"') {
      const beforeQuote = trimmed.slice(0, -1).trimEnd();
      if (!beforeQuote || /[:.!?…(\[]$/.test(beforeQuote)) return false;
      return true;
    }
    // Если тире стоит сразу после конца фразы (. — / ! — / ? —), слово после него может быть началом новой реплики
    if (/[—–-]/.test(lastCh) && /[:.!?…]\s*[—–-]$/.test(trimmed)) return false;
    return true;
  }

  function detectAutoProperNouns(bodyParas) {
    const midCapStemCounts = new Map();
    const lowerStemCounts = new Map();
    const sampleByStem = new Map();
    const wordRe = /[а-яёА-ЯЁ]{3,}/g;

    for (const p of bodyParas) {
      if (p.isChapterHeader) continue;
      const sents = splitSentences(p.text);
      for (const s of sents) {
        let m;
        wordRe.lastIndex = 0;
        while ((m = wordRe.exec(s.text)) !== null) {
          const rw = m[0];
          const lw = rw.toLowerCase();
          if (STOP_WORDS.has(lw)) continue;
          const st = stemRu(lw);
          if (st.length < 3) continue;

          if (rw === lw) {
            lowerStemCounts.set(st, (lowerStemCounts.get(st) || 0) + 1);
          } else if (isTitleCaseWord(rw) && isMidSentenceCap(s.text, m.index)) {
            midCapStemCounts.set(st, (midCapStemCounts.get(st) || 0) + 1);
            if (!sampleByStem.has(st)) sampleByStem.set(st, rw);
          }
        }
      }
    }

    const detectedNames = [];
    for (const [st, mc] of midCapStemCounts.entries()) {
      detectedNames.push({ stem: st, name: sampleByStem.get(st), count: mc });
    }
    detectedNames.sort((a, b) => b.count - a.count);

    function isAutoProperToken(rw, st) {
      // Защищаем только написание с Заглавной буквы, если эта основа хотя бы раз встретилась именем в середине фразы.
      // Обычные строчные омонимы («роман», «верила») при этом продолжают проверяться на повторы!
      return isTitleCaseWord(rw) && (midCapStemCounts.get(st) || 0) >= 1;
    }

    return {
      midCapStemCounts,
      lowerStemCounts,
      names: detectedNames.map(x => x.name),
      isAutoProperToken
    };
  }


  /* ==========================================================================
     5. LAYER 1 ANALYSIS ENGINE (COMMERCIAL MODES + 5 NEW PROSE CHECKS)
     ========================================================================== */
  function analyzeText(fullText, modeCfg, preset, opts, ignoredKeys, deepAiIssues, spellingIssues) {
    const issues = [];
    let seq = 1;

    const rawLines = fullText.split('\n');
    const paragraphs = [];
    let cursor = 0;

    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i];
      const start = cursor, end = cursor + line.length;
      cursor = end + 1;
      const trimmed = line.trim();
      const isSceneBreak = /^(\*{3,}|(?:\*\s+){2,}\*|•(?:\s*•){2,}|·(?:\s*·){2,})$/.test(trimmed);
      const isDashSep = /^---+$/.test(trimmed);
      paragraphs.push({
        index: i, displayNum: 0, text: line, start, end,
        isEmpty: trimmed.length === 0, isSceneBreak, isDashSep, isFooterSep: false,
        isFooter: false, isInlineFootnote: false, isAuthorNote: false, isChapterHeader: false, isMetaLine: false,
        sceneId: 0, spans: []
      });
    }

    // Линия `---` считается началом подвала сносок ТОЛЬКО если после неё уже нет основного текста главы
    const FOOTNOTE_DEF_RE = /^(?:[*_]+\s*)?(?:\[(\d+)\]|\{(\d+)\})(?:\s*[*_]+)?\s+\S/;
    const AUTHOR_NOTE_RE = /^[*_]*\s*(прим\.?\s*автора|примечани[ея]\s*автора|от\s*автора|прим\.?\s*переводчика)/i;
    for (let i = paragraphs.length - 1; i >= 0; i--) {
      if (!paragraphs[i].isDashSep) continue;
      const after = paragraphs.slice(i + 1).filter(p => !p.isEmpty);
      if (after.length && after.every(p => FOOTNOTE_DEF_RE.test(p.text.trim()) || AUTHOR_NOTE_RE.test(p.text.trim()))) {
        paragraphs[i].isFooterSep = true;
        for (const p of after) p.isFooter = true;
        break;
      }
    }

    let currentScene = 0, inAuthorNote = false, visibleNum = 0;
    for (let i = 0; i < paragraphs.length; i++) {
      const p = paragraphs[i];
      const tr = p.text.trim();
      if (p.isEmpty) continue;
      p.displayNum = ++visibleNum;
      if (p.isFooter) { inAuthorNote = false; continue; }
      if (p.isFooterSep) { inAuthorNote = false; continue; }
      if (p.isSceneBreak || p.isDashSep) { p.isSceneBreak = true; currentScene++; inAuthorNote = false; continue; }
      if (FOOTNOTE_DEF_RE.test(tr)) { p.isInlineFootnote = true; inAuthorNote = false; continue; }
      if (AUTHOR_NOTE_RE.test(tr)) { p.isAuthorNote = true; inAuthorNote = true; continue; }
      if (inAuthorNote) { p.isAuthorNote = true; continue; }
      if (/^https?:\/\/\S+$/i.test(tr) || /^#{2,}$/.test(tr)) { p.isMetaLine = true; continue; }
      if (/^[*_#]*\s*(глава|часть|пролог|эпилог)(?![а-яёА-ЯЁ])/i.test(tr) && tr.length < 100) p.isChapterHeader = true;
      p.sceneId = currentScene;
      p.spans = parseParagraphSpans(p.text);
    }

    const addIssue = (obj) => {
      const p = paragraphs[obj.paraIdx];
      const snippet = (p ? p.text : '').replace(/\s+/g, ' ').trim().slice(0, 40).toLowerCase();
      const key = `${obj.category}|${(obj.text || '').toLowerCase()}|${snippet}`;
      if (ignoredKeys && ignoredKeys.has(key)) return;
      issues.push({ id: 'i_' + (seq++), key, paraDisplayNum: p ? p.displayNum : (obj.paraIdx + 1), ...obj });
    };

    const bodyParas = paragraphs.filter(p => !p.isEmpty && !p.isSceneBreak && !p.isFooterSep && !p.isFooter && !p.isInlineFootnote && !p.isAuthorNote && !p.isMetaLine);
    const footnoteParas = paragraphs.filter(p => (p.isFooter || p.isInlineFootnote) && !p.isEmpty);

    let totalWords = 0;
    const allSentenceMeta = [];
    const whitelistStems = new Set((preset.whitelist_names || []).map(n => stemRu(n)));
    const autoProper = detectAutoProperNouns(bodyParas);

    const bodyFootnotes = new Map();
    const definedFootnotes = new Map();
    let inlineFnCount = 0;

    for (const p of footnoteParas) {
      const m = p.text.trim().match(/^(?:[*_]+\s*)?(?:\[(\d+)\]|\{(\d+)\})/);
      if (m) {
        const num = m[1] || m[2];
        if (p.isInlineFootnote) inlineFnCount++;
        if (!definedFootnotes.has(num)) definedFootnotes.set(num, { count: 1 });
        else definedFootnotes.get(num).count++;
      }
    }


    const grayNoiseHist = [], restlessHist = [], sceneWarmth = new Map(), dashPunchlines = [], donorCounts = new Map(), stemWin = new Map(), litHits = [], dramaticTagHist = [];
    const authorDashParas = [], ruleOfThreeHits = [];
    let totalAuthorDashes = 0;
    // Паттерн «правила трёх» (три однородных определения/абстракции подряд: «X, Y и Z»)
    const RULE_OF_THREE_RE = /([а-яёА-ЯЁ]{4,}(?:ый|ий|ой|ая|яя|ое|ее|ые|ие|ого|его|ому|ему|ым|им|ом|ем|ую|юю|ых|их|ыми|ими|ость|ости|остью|ение|ения|ание|ания|ство|ства)),\s+([а-яё]{4,}(?:ый|ий|ой|ая|яя|ое|ее|ые|ие|ого|его|ому|ему|ым|им|ом|ем|ую|юю|ых|их|ыми|ими|ость|ости|остью|ение|ения|ание|ания|ство|ства))\s+и\s+([а-яё]{4,}(?:ый|ий|ой|ая|яя|ое|ее|ые|ие|ого|его|ому|ему|ым|им|ом|ем|ую|юю|ых|их|ыми|ими|ость|ости|остью|ение|ения|ание|ания|ство|ства))/gi;
    let prevSentStems = new Map();

    for (let bIdx = 0; bIdx < bodyParas.length; bIdx++) {
      const p = bodyParas[bIdx];
      const text = p.text, base = p.start;
      const wordsInPara = text.match(/[а-яёА-ЯЁ*]+(?:-[а-яёА-ЯЁ*]+)*/g) || [];
      totalWords += wordsInPara.length;
      const isDlgPara = /^\s*[—–-]\s+/.test(text);

      // Footnote refs ([1] and {1})
      const fnRe = /(?:\[(\d+)\]|\{(\d+)\})/g;
      let fnm;
      while ((fnm = fnRe.exec(text)) !== null) {
        const num = fnm[1] || fnm[2];
        if (!bodyFootnotes.has(num)) bodyFootnotes.set(num, []);
        bodyFootnotes.get(num).push({ start: base + fnm.index, end: base + fnm.index + fnm[0].length, paraIdx: p.index, raw: fnm[0] });
      }

      if (p.isChapterHeader) continue;

      // 1. AI Clichés & Psycho-Gloss
      for (const r of AI_CLICHES) {
        for (const h of findBounded(text, r.re)) {
          addIssue({ category: 'ai', severity: r.sev, shortTitle: r.title, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: r.reason, suggest: r.suggest });
        }
      }
      for (const h of findBounded(text, PSYCHO_GLOSS_RE)) {
        addIssue({ category: 'ai', severity: 'error', shortTitle: 'Психо-глянец / HR-термин', start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: 'Поп-психология и HR-лексика выдают шаблонный текст.', suggest: 'Замените на живую, образную речь.' });
      }
      for (const h of findBounded(text, AI_LIT_RE)) litHits.push({ start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text });

      // 2. NEW Writer Style Checks (Канцелярит, Бульварщина, Анахронизмы, Причастия)
      if (modeCfg.enableKancelyarit) {
        for (const r of KANCELYARIT) {
          for (const h of findBounded(text, r.re)) {
            if (getSpanTypeAt(p.spans, h.start) !== 'narration' && modeCfg.id !== 'article') continue;
            addIssue({ category: 'style', severity: 'warn', shortTitle: r.title, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: r.reason, suggest: r.suggest || 'Замените на сильный глагол.', chips: r.chips || [], canDelete: !!r.canDelete });
          }
        }
      }
      if (modeCfg.enablePulp) {
        for (const r of PULP_CLICHES) {
          for (const h of findBounded(text, r.re)) {
            addIssue({ category: 'style', severity: 'warn', shortTitle: r.title, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: r.reason, suggest: r.suggest });
          }
        }
      }
      if (modeCfg.enableAnachronisms) {
        for (const h of findBounded(text, ANACHRONISMS_RE)) {
          addIssue({ category: 'style', severity: 'error', shortTitle: `Анахронизм («${h.text}»)`, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: 'Современное офисное или сленговое слово ломает атмосферу фэнтези/исторички.', suggest: 'Подберите вневременной синоним.' });
        }
      }
      if (modeCfg.enableDialogueAttr && isDlgPara) {
        for (const h of findBounded(text, DRAMATIC_TAGS_RE)) {
          if (getSpanTypeAt(p.spans, h.start) === 'narration') {
            dramaticTagHist.push({ bIdx, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text });
          }
        }
      }

      // 3. Rhythm, Tense-shift & Tautologies (с подсветкой конкретных слов в абзацных метках)
      const sents = splitSentences(text);
      let gerundStreak = 0, gerundStreakHls = [], recipeStreak = 1, recipeHls = [], telegraphStreak = 0, telegraphHls = [], anaphoraStreak = 1, anaphoraHls = [], multiGerundAdded = false;

      for (let sIdx = 0; sIdx < sents.length; sIdx++) {
        const s = sents[sIdx];
        allSentenceMeta.push({ wordCount: s.wordCount, text: s.text, paraDisplayNum: p.displayNum, paraIdx: p.index });

        const gHits = findBounded(s.text, GERUND_RE);
        if (gHits.length >= 2 && !multiGerundAdded) {
          multiGerundAdded = true;
          addIssue({
            category: 'rhythm', severity: 'warn', isParaLevel: true, paraIdx: p.index, start: base, end: base + text.length,
            badge: `Деепричастия (${gHits.length})`, shortTitle: `Перегруз деепричастий (${gHits.length} в фразе)`,
            text: s.text,
            highlights: gHits.map(x => ({ start: base + s.start + x.start, end: base + s.start + x.end })),
            reason: `В одной фразе ${gHits.length} деепричастия: ${gHits.map(x => '«' + x.text + '»').join(', ')}.`,
            suggest: 'Разгрузите предложение — часть деепричастий замените простыми глаголами.'
          });
        }
        if (gHits.length >= 1) {
          gerundStreak++;
          gerundStreakHls.push({ start: base + s.start + gHits[0].start, end: base + s.start + gHits[0].end });
        } else {
          gerundStreak = 0;
          gerundStreakHls = [];
        }
        if (gerundStreak === 3) {
          addIssue({
            category: 'rhythm', severity: 'warn', isParaLevel: true, paraIdx: p.index, start: base, end: base + text.length,
            badge: 'Спам деепричастий', shortTitle: '3+ фразы подряд с деепричастиями',
            text: 'Спам деепричастий',
            highlights: gerundStreakHls.slice(),
            reason: 'Три фразы подряд с деепричастиями — частая побочка правки ИИ.',
            suggest: 'Чередуйте синтаксис.'
          });
        }

        // NEW WRITER CHECK 5: Participle overload (>= 3 heavy participles in one sentence)
        const partHits = findBounded(s.text, PARTICIPLE_RE);
        if (partHits.length >= 3) {
          addIssue({
            category: 'style', severity: 'info', isParaLevel: true, paraIdx: p.index, start: base, end: base + text.length,
            badge: `Причастия (${partHits.length})`, shortTitle: `Тяжёлые причастия (${partHits.length} в фразе)`,
            text: s.text,
            highlights: partHits.map(x => ({ start: base + s.start + x.start, end: base + s.start + x.end })),
            reason: `Фраза перегружена причастиями (${partHits.map(x => x.text).join(', ')}).`,
            suggest: 'Замените часть причастий живыми глаголами.'
          });
        }

        if (s.wordCount <= 4) {
          telegraphStreak++;
          telegraphHls.push({ start: base + s.start, end: base + s.end, text: s.text });
        } else {
          telegraphStreak = 0;
          telegraphHls = [];
        }
        if (telegraphStreak === 4) {
          addIssue({
            category: 'rhythm', severity: 'info', isParaLevel: true, paraIdx: p.index, start: base, end: base + text.length,
            badge: 'Рубленый ритм', shortTitle: 'Рубленый ритм (4+ коротких фразы)',
            text: telegraphHls.map(x => x.text).join(' '),
            highlights: telegraphHls.map(x => ({ start: x.start, end: x.end })),
            reason: 'Четыре короткие фразы (≤4 слов) подряд. В экшене или кульминации это сильный приём, а в спокойной сцене может звучать «телеграфно».',
            suggest: 'Если сцена спокойная — объедините часть фраз; в экшене смело игнорируйте.'
          });
        }

        if (sIdx > 0) {
          const prev = sents[sIdx - 1];
          const diff = Math.abs(s.wordCount - prev.wordCount);
          if (s.wordCount >= 6 && prev.wordCount >= 6 && diff <= 2 && diff / Math.max(s.wordCount, prev.wordCount) <= 0.16) {
            if (recipeStreak === 1) recipeHls = [{ start: base + prev.start, end: base + prev.end }];
            recipeHls.push({ start: base + s.start, end: base + s.end });
            recipeStreak++;
          } else {
            recipeStreak = 1;
            recipeHls = [];
          }
          if (recipeStreak === 4) {
            addIssue({
              category: 'rhythm', severity: 'info', isParaLevel: true, paraIdx: p.index, start: base, end: base + text.length,
              badge: 'Ровный ритм', shortTitle: 'Монотонный ритм (4+ равных фразы)',
              text: '4+ предложения почти одинаковой длины подряд',
              highlights: recipeHls.slice(),
              reason: 'Четыре фразы подряд имеют почти одинаковую длину — ритм звучит монотонно.',
              suggest: 'Добавьте контраст: сократите одну фразу или объедините две.'
            });
          }
          if (s.firstWord === prev.firstWord && s.firstWord.length > 0) {
            if (anaphoraStreak === 1) {
              const prevFw = prev.text.match(/[а-яёА-ЯЁ*]+/);
              if (prevFw) anaphoraHls = [{ start: base + prev.start + prevFw.index, end: base + prev.start + prevFw.index + prevFw[0].length }];
            }
            const curFw = s.text.match(/[а-яёА-ЯЁ*]+/);
            if (curFw) anaphoraHls.push({ start: base + s.start + curFw.index, end: base + s.start + curFw.index + curFw[0].length });
            anaphoraStreak++;
          } else {
            anaphoraStreak = 1;
            anaphoraHls = [];
          }
          if (anaphoraStreak === 3) {
            addIssue({
              category: 'rhythm', severity: 'warn', isParaLevel: true, paraIdx: p.index, start: base, end: base + text.length,
              badge: `Анафора («${s.firstWord}»)`, shortTitle: `Анафора («${s.firstWord}» 3×)`,
              text: `3+ фразы подряд с «${s.firstWord}»`,
              highlights: anaphoraHls.slice(),
              reason: 'Одинаковое начало фраз подряд.',
              suggest: 'Перестройте начало одной из фраз.'
            });
          }
        }

        // Tautology Radar (авто-исключение имён + смягчение повторов в диалогах до info)
        const currStems = new Map();
        const swRe = /[а-яёА-ЯЁ*]{4,}/g;
        let wm;
        while ((wm = swRe.exec(s.text)) !== null) {
          const rw = wm[0], lw = rw.toLowerCase();
          if (STOP_WORDS.has(lw)) continue;
          const st = stemRu(lw);
          if (st.length < 3 || whitelistStems.has(st)) continue;
          if (autoProper.isAutoProperToken(rw, st)) continue;
          const aS = base + s.start + wm.index, aE = aS + rw.length;
          const inDlg = getSpanTypeAt(p.spans, s.start + wm.index) === 'dialogue';
          if (prevSentStems.has(st) && !currStems.has(st)) {
            const ph = prevSentStems.get(st);
            addIssue({
              category: 'tautology',
              severity: inDlg ? 'info' : 'warn',
              shortTitle: inDlg ? `Повтор в диалоге («${ph.word}» → «${rw}»)` : `Ближний повтор («${ph.word}» → «${rw}»)`,
              start: aS, end: aE, paraIdx: p.index, text: rw,
              reason: inDlg
                ? `Повтор в прямой речи: «${ph.word}» и «${rw}». В живом диалоге это часто естественно — проверьте уместность.`
                : `Повтор однокоренного слова в соседних фразах: «${ph.word}» и «${rw}».`,
              suggest: inDlg ? 'Если повтор работает на живую речь — оставьте как есть.' : 'Замените синонимом или перестройте фразу.'
            });
          }
          if (!currStems.has(st)) currStems.set(st, { word: rw });
          if (!inDlg) {
            if (!stemWin.has(st)) stemWin.set(st, []);
            stemWin.get(st).push({ paraIdx: p.index, bIdx, start: aS, end: aE, word: rw });
          }
        }
        prevSentStems = currStems;

        // Калька «горячий» — проверяем физический жар по ВСЕМУ предложению (фиксит «горячий, только что сваренный кофе»)
        if (modeCfg.enableCalque) {
          for (const h of findBounded(s.text, HOT_RE)) {
            if (getSpanTypeAt(p.spans, s.start + h.start) !== 'narration') continue;
            if (PHYSICAL_HEAT_RE.test(s.text)) continue;
            addIssue({ category: 'calque', severity: 'warn', shortTitle: 'Калька «горячий» (hot)', start: base + s.start + h.start, end: base + s.start + h.end, paraIdx: p.index, text: h.text, reason: 'Возможная калька с «hot» для внешности/оценки.', suggest: 'Если речь про температуру — игнорируйте; иначе замените.' });
          }
        }
      }

      if (!isDlgPara) {
        const pm = text.match(/\s[—–]\s+([а-яёА-ЯЁ*]+(?:\s+[а-яёА-ЯЁ*]+){0,4}[.!?…])\s*$/);
        if (pm) dashPunchlines.push({ start: base + pm.index, end: base + text.length, paraIdx: p.index, text: pm[0].trim() });
      }

      // Радар пунктуации ИИ (blader/humanizer): авторское тире «—» строго вне диалогов + «правило трёх»
      const paraAuthorDashes = [];
      for (const sp of p.spans) {
        if (sp.type !== 'narration') continue;
        const seg = text.slice(sp.start, sp.end);
        const adRe = /\s[—–]\s/g;
        let adm;
        while ((adm = adRe.exec(seg)) !== null) {
          paraAuthorDashes.push({
            start: base + sp.start + adm.index + 1,
            end: base + sp.start + adm.index + 2,
            paraIdx: p.index,
            text: seg[adm.index + 1]
          });
        }
        // «Правило трёх» в авторском повествовании
        let r3m;
        RULE_OF_THREE_RE.lastIndex = 0;
        while ((r3m = RULE_OF_THREE_RE.exec(seg)) !== null) {
          ruleOfThreeHits.push({
            bIdx,
            paraIdx: p.index,
            start: base + sp.start + r3m.index,
            end: base + sp.start + r3m.index + r3m[0].length,
            text: r3m[0]
          });
        }
      }
      if (paraAuthorDashes.length > 0) {
        totalAuthorDashes += paraAuthorDashes.length;
        authorDashParas.push({ bIdx, paraIdx: p.index, dashes: paraAuthorDashes });
        // Проверка перегруза авторским тире внутри одного предложения (3+ тире в одной фразе)
        for (const s of sents) {
          const sAbsStart = base + s.start, sAbsEnd = base + s.end;
          const inSent = paraAuthorDashes.filter(d => d.start >= sAbsStart && d.end <= sAbsEnd);
          if (inSent.length >= 3) {
            addIssue({
              category: 'ai',
              subKind: 'punct_ai',
              severity: 'warn',
              isParaLevel: true,
              paraIdx: p.index,
              start: base,
              end: base + text.length,
              badge: `Тире в фразе (${inSent.length}×)`,
              shortTitle: `Перегруз авторского тире (${inSent.length}× в фразе)`,
              text: s.text,
              highlights: inSent.map(d => ({ start: d.start, end: d.end })),
              reason: `В одном предложении ${inSent.length} авторских тире «—» — частый пунктуационный тик нейросетей.`,
              suggest: 'Часть тире замените запятыми, скобками или разбейте фразу на две.'
            });
            break;
          }
        }
      }

      if (preset.donor_code_overuse && Array.isArray(preset.donor_code_overuse.words)) {
        for (const dw of preset.donor_code_overuse.words) {
          if (!dw) continue;
          for (const h of findBounded(text, new RegExp(escapeRegex(dw) + '[а-яё*]*', 'gi'))) {
            if (!donorCounts.has(dw)) donorCounts.set(dw, []);
            donorCounts.get(dw).push({ start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text });
          }
        }
      }

      // 4. Noise, Filters, Restless Body
      for (const h of findBounded(text, GRAY_NOISE_RE)) {
        if (getSpanTypeAt(p.spans, h.start) !== 'narration' && modeCfg.id !== 'article') continue;
        grayNoiseHist.push({ bIdx, paraIdx: p.index, start: base + h.start, end: base + h.end, text: h.text });
      }
      if (modeCfg.enableRestless) {
        for (const h of findBounded(text, SPATIAL_RE)) {
          if (getSpanTypeAt(p.spans, h.start) !== 'narration') continue;
          addIssue({ category: 'noise', severity: 'warn', shortTitle: `Анти-Рядом («${h.text}»)`, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: 'Пространственный костыль.', suggest: 'Переведите в осязаемую позицию тела или уберите.', canDelete: true, chips: h.text.toLowerCase() === 'рядом' ? ['вплотную','за плечом','у локтя'] : [] });
        }
        for (const h of findBounded(text, SENSORY_RE)) {
          if (getSpanTypeAt(p.spans, h.start) !== 'narration') continue;
          addIssue({ category: 'noise', severity: 'warn', shortTitle: `Глагол-фильтр («${h.text}»)`, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: 'Сенсорный посредник дистанцирует читателя.', suggest: 'Покажите объект или чувство напрямую.' });
        }
        for (const h of findBounded(text, WARMTH_RE)) {
          if (getSpanTypeAt(p.spans, h.start) !== 'narration') continue;
          if (!sceneWarmth.has(p.sceneId)) sceneWarmth.set(p.sceneId, []);
          sceneWarmth.get(p.sceneId).push({ start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text });
        }
        for (const h of findBounded(text, RESTLESS_RE)) {
          if (getSpanTypeAt(p.spans, h.start) !== 'narration') continue;
          restlessHist.push({ bIdx, paraIdx: p.index, start: base + h.start, end: base + h.end, text: h.text });
        }
      }

      // 5. Calque & Dialogues (active in Translation & Fantasy modes!)
      if (modeCfg.enableCalque) {
        for (const h of findBounded(text, TAG_Q_RE)) {
          if (getSpanTypeAt(p.spans, h.start) === 'dialogue') {
            addIssue({ category: 'calque', severity: 'error', shortTitle: `Калька «${h.text}» (right?)`, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: 'Калька английского вопроса-хвостика.', suggest: 'Замените на живой русский вариант.', chips: ['да?','правда?','ведь так?'], canDelete: true });
          }
        }
        for (const h of findBounded(text, FINE_RE)) {
          if (getSpanTypeAt(p.spans, h.start) === 'dialogue') {
            const chips = modeCfg.id === 'fantasy' ? ['Пустое','Оставь','Жить буду','Я с тобой'] : ['Да забей','Ничего страшного','Жить буду','Я здесь','Договорились'];
            addIssue({ category: 'calque', severity: 'warn', shortTitle: 'Синдром «Всё нормально»', start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: 'Калька с Fine / Okay / Alright.', suggest: 'Переведите живую интенцию героя.', chips });
          }
        }
        for (const r of ACTION_CALQUES) {
          for (const h of findBounded(text, r.re)) {
            addIssue({ category: 'calque', severity: 'error', shortTitle: r.title, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: r.reason, suggest: r.suggest || 'Живой русский вариант:', chips: r.chips || [], canDelete: !!r.canDelete });
          }
        }
        for (const h of findBounded(text, EXCESS_POSS_RE)) {
          if (getSpanTypeAt(p.spans, h.start) !== 'narration') continue;
          const stripped = h.text.replace(/^\S+\s+/, '');
          addIssue({ category: 'calque', severity: 'warn', shortTitle: `Лишнее притяжательное («${h.text}»)`, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: 'Возможная английская калька с лишним «свой/мой».', suggest: `Естественнее без местоимения: «${stripped}».`, replace: stripped, chips: [stripped] });
        }
        for (const h of findBounded(text, EXCESS_POSS_HIS_RE)) {
          if (getSpanTypeAt(p.spans, h.start) !== 'narration') continue;
          const stripped = h.text.replace(/^(на|в|под)\s+\S+\s+/i, '$1 ');
          addIssue({ category: 'calque', severity: 'warn', shortTitle: `Лишнее притяжательное («${h.text}»)`, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: 'Частая английская калька с лишним «его/её».', suggest: `Проверьте, не звучит ли естественнее «${stripped}».`, replace: stripped, chips: [stripped] });
        }
        const dHits = findBounded(text, DEMO_RE).filter(h => getSpanTypeAt(p.spans, h.start) === 'narration');
        if (dHits.length >= 4) {
          addIssue({
            category: 'calque', severity: 'warn', isParaLevel: true, paraIdx: p.index, start: base, end: base + text.length,
            badge: `Указательные (${dHits.length}×)`, shortTitle: `Спам указательных (${dHits.length}×)`,
            text: dHits.map(x => x.text).join(', '),
            highlights: dHits.map(x => ({ start: base + x.start, end: base + x.end })),
            reason: 'Перебор «этот/такой» в одном абзаце (калька с this/that).',
            suggest: 'Уберите лишние.'
          });
        }
        // Прямая речь, вклеенная в середину строки после двоеточия (артефакт машперевода)
        const inlineDlgM = text.match(/[а-яё]:\s+[—–-]\s*[А-ЯЁ]/);
        if (inlineDlgM) {
          addIssue({
            category: 'calque', severity: 'warn', shortTitle: 'Диалог вклеен в строку',
            start: base + inlineDlgM.index + 1, end: base + inlineDlgM.index + inlineDlgM[0].length,
            paraIdx: p.index, text: inlineDlgM[0].slice(1),
            reason: 'Прямая речь после «: —» вклеена внутрь абзаца (частый след английских кавычек в машпереводе).',
            suggest: 'Вынесите реплику с новой строки или оформите русскими кавычками «…».'
          });
        }
      }

      // 6. Pronouns (калибровка по ПЛОТНОСТИ + кучности в одной фразе — длинные живые абзацы не наказывает!)
      const narrWords = p.spans.filter(sp => sp.type === 'narration').map(sp => text.slice(sp.start, sp.end)).join(' ').match(/[а-яёА-ЯЁ*]+/g) || [];
      const isPronounOverloaded = (hits) => {
        if (hits.length < 3) return false;
        const density = hits.length / Math.max(1, narrWords.length);
        if (hits.length >= 6) return true;
        if (hits.length >= 4 && density >= 0.085) return true;
        if (hits.length === 3 && density >= 0.125) return true;
        for (const s of sents) {
          const inS = hits.filter(h => h.start >= s.start && h.end <= s.end);
          if (inS.length >= 3) return true;
        }
        return false;
      };
      if (narrWords.length >= 16 && modeCfg.id !== 'article') {
        const isFirstPov = opts.pov === '1st';
        if (isFirstPov) {
          const iProns = findBounded(text, /(я|меня|мне|мной|мною|мой|моя|моё|мое|мои)/gi).filter(h => getSpanTypeAt(p.spans, h.start) === 'narration');
          if (isPronounOverloaded(iProns)) {
            const pct = Math.round((iProns.length / narrWords.length) * 100);
            addIssue({
              category: 'tautology', severity: 'warn', isParaLevel: true, paraIdx: p.index, start: base, end: base + text.length,
              badge: `Яканье (${iProns.length}×)`, shortTitle: `Яканье (${iProns.length}× на ${narrWords.length} сл.)`,
              text: `«я/меня/мне» встречаются ${iProns.length} раз(а) (${pct}%): ${iProns.map(x => x.text).join(', ')}`,
              highlights: iProns.map(x => ({ start: base + x.start, end: base + x.end })),
              reason: `Высокая плотность местоимений 1-го лица (${iProns.length} на ${narrWords.length} сл., ${pct}%) или их скопление в одной фразе.`,
              suggest: 'Опустите часть «я», где субъект очевиден, но не превращайте речь в телеграфный рапорт.'
            });
          }
        }
        // В 3-м лице — основной фокус, в 1-м лице — второстепенный фокус (остальные персонажи в сцене)
        const mP = findBounded(text, /(он|его|ему|им|нём|нем)/gi).filter(h => getSpanTypeAt(p.spans, h.start) === 'narration');
        const fP = findBounded(text, /(она|её|ее|ей|ею|ней)/gi).filter(h => getSpanTypeAt(p.spans, h.start) === 'narration');
        if (isPronounOverloaded(mP)) {
          const pct = Math.round((mP.length / narrWords.length) * 100);
          addIssue({
            category: 'tautology', severity: 'warn', isParaLevel: true, paraIdx: p.index, start: base, end: base + text.length,
            badge: isFirstPov ? `Фокус «он» (${mP.length}×)` : `Онканье (${mP.length}×)`,
            shortTitle: isFirstPov ? `Второстепенный фокус «он» (${mP.length}× на ${narrWords.length} сл.)` : `Онканье (${mP.length}× на ${narrWords.length} сл.)`,
            text: `«он/его/ему» встречаются ${mP.length} раз(а) (${pct}%): ${mP.map(x => x.text).join(', ')}`,
            highlights: mP.map(x => ({ start: base + x.start, end: base + x.end })),
            reason: isFirstPov
              ? `В сцене от 1-го лица слишком высокая плотность «он/его/ему» для другого героя (${mP.length} на ${narrWords.length} сл., ${pct}%).`
              : `Высокая плотность мужских местоимений (${mP.length} на ${narrWords.length} сл., ${pct}%) или их скопление в одной фразе.`,
            suggest: 'Объедините пару фраз, опустите лишнее «он» или верните имя героя.'
          });
        }
        if (isPronounOverloaded(fP)) {
          const pct = Math.round((fP.length / narrWords.length) * 100);
          addIssue({
            category: 'tautology', severity: 'warn', isParaLevel: true, paraIdx: p.index, start: base, end: base + text.length,
            badge: isFirstPov ? `Фокус «она» (${fP.length}×)` : `Онаканье (${fP.length}×)`,
            shortTitle: isFirstPov ? `Второстепенный фокус «она» (${fP.length}× на ${narrWords.length} сл.)` : `Онаканье (${fP.length}× на ${narrWords.length} сл.)`,
            text: `«она/её/ей» встречаются ${fP.length} раз(а) (${pct}%): ${fP.map(x => x.text).join(', ')}`,
            highlights: fP.map(x => ({ start: base + x.start, end: base + x.end })),
            reason: isFirstPov
              ? `В сцене от 1-го лица слишком высокая плотность «она/её/ей» для другой героини (${fP.length} на ${narrWords.length} сл., ${pct}%).`
              : `Высокая плотность женских местоимений (${fP.length} на ${narrWords.length} сл., ${pct}%) или их скопление в одной фразе.`,
            suggest: 'Объедините пару фраз, опустите лишнее «она» или верните имя героини.'
          });
        }
      }
      if (modeCfg.enableEpithets) {
        for (const h of findBounded(text, EPITHET_RE)) {
          if (getSpanTypeAt(p.spans, h.start) !== 'narration') continue;
          addIssue({ category: 'tautology', severity: 'warn', shortTitle: `Серый ярлык («${h.text}»)`, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: 'Серый ярлык / «суп из эпитетов» в авторской речи.', suggest: 'Для главных героев используйте имя или местоимение.' });
        }
      }

      // 7. Tech & Typography (с флагом autoFix: true для безопасной авточистки в 1 клик)
      if (opts.yoStrict) {
        const wRe = /[а-яёА-ЯЁ*]+/g;
        let wsm;
        while ((wsm = wRe.exec(text)) !== null) {
          const raw = wsm[0];
          const fixed = checkYoHard(raw);
          if (fixed) {
            addIssue({ category: 'tech', severity: 'error', autoFix: true, shortTitle: `Буква «ё» (${raw} → ${fixed})`, start: base + wsm.index, end: base + wsm.index + raw.length, paraIdx: p.index, text: raw, reason: 'Пропущена буква «ё».', suggest: `Заменить на «${fixed}».`, replace: fixed, chips: [fixed] });
          } else if (YO_HOMONYMS[raw.toLowerCase()]) {
            const hom = YO_HOMONYMS[raw.toLowerCase()];
            addIssue({ category: 'tech', severity: 'info', shortTitle: `Проверь «ё» (${raw})`, start: base + wsm.index, end: base + wsm.index + raw.length, paraIdx: p.index, text: raw, reason: hom.reason, suggest: 'Уточните по контексту.', chips: hom.chips.map(c => preserveCase(raw, c)) });
          }
        }
      }

      const profMode = opts.profanityMode || (opts.profanityStar === false ? 'off' : 'star');
      if (profMode !== 'off') {
        const pRe = /[а-яёА-ЯЁ*]+/g;
        let pm;
        while ((pm = pRe.exec(text)) !== null) {
          const hit = checkProfanityToken(pm[0], profMode);
          if (hit) {
            const hStart = base + pm.index + hit.leadOff;
            addIssue({
              category: 'tech',
              severity: 'error',
              shortTitle: hit.shortTitle,
              start: hStart,
              end: hStart + hit.text.length,
              paraIdx: p.index,
              text: hit.text,
              reason: hit.reason,
              suggest: hit.suggest,
              replace: hit.replace,
              chips: hit.chips
            });
          }
        }
      }

      // Лишние двойные пробелы внутри строки (не трогаем таблицы и Markdown-переносы в конце)
      if (!/[|\t]/.test(text)) {
        for (const spaces of text.matchAll(/(?<=\S) {2,}(?=\S)/g)) {
          const next = text[spaces.index + spaces[0].length];
          const replacement = /[,;.!?]/.test(next) ? '' : ' ';
          addIssue({
            category: 'tech', severity: 'warn', autoFix: true, shortTitle: 'Лишние пробелы',
            start: base + spaces.index, end: base + spaces.index + spaces[0].length, paraIdx: p.index,
            text: spaces[0], reason: 'Внутри строки несколько пробелов подряд.', suggest: 'Убрать лишние пробелы.',
            replace: replacement, chips: [replacement || 'убрать']
          });
        }
      }
      const bd = text.match(/^(\s*)([-–])(\s+)/);
      if (bd) {
        const dS = bd[1].length;
        addIssue({ category: 'tech', severity: 'error', autoFix: true, shortTitle: 'Дефис/короткое тире вместо «—»', start: base + dS, end: base + dS + 1, paraIdx: p.index, text: bd[2], reason: 'В начале реплики нужен знак длинного тире «—».', suggest: 'Заменить на «—».', replace: '—', chips: ['—'] });
      }
      const biRe = /([,.!?…:]\s+)([-–])(\s+)/g;
      let idm;
      while ((idm = biRe.exec(text)) !== null) {
        const dS = idm.index + idm[1].length;
        addIssue({ category: 'tech', severity: 'error', autoFix: true, shortTitle: 'Короткое тире/дефис вместо «—»', start: base + dS, end: base + dS + 1, paraIdx: p.index, text: idm[2], reason: 'Внутри диалога нужно длинное тире «—».', suggest: 'Заменить на «—».', replace: '—', chips: ['—'] });
      }
      // Нет пробела после тире прямой речи (например, «—Мне», «: —Да»)
      const noSpRe = /(^|\s)([—–])([А-ЯЁа-яё])/g;
      let nsm;
      while ((nsm = noSpRe.exec(text)) !== null) {
        const dS = nsm.index + nsm[1].length;
        addIssue({ category: 'tech', severity: 'error', autoFix: true, shortTitle: 'Нет пробела после тире «—»', start: base + dS, end: base + dS + 1, paraIdx: p.index, text: nsm[2], reason: 'После тире в прямой речи обязателен пробел.', suggest: 'Заменить на «— ».', replace: '— ', chips: ['— '] });
      }
      const sqRe = /"[^"\n]+"/g;
      let sqm;
      while ((sqm = sqRe.exec(text)) !== null) {
        const fq = `«${sqm[0].slice(1, -1)}»`;
        addIssue({ category: 'tech', severity: 'error', autoFix: true, shortTitle: 'Прямые кавычки', start: base + sqm.index, end: base + sqm.index + sqm[0].length, paraIdx: p.index, text: sqm[0], reason: 'Используйте русские кавычки-«ёлочки».', suggest: `Заменить на ${fq}.`, replace: fq, chips: [fq] });
      }

      if (modeCfg.id === 'translation' || modeCfg.id === 'fantasy') {
        // Маскируем URL, чтобы ссылки не давали ложных срабатываний на латиницу
        const textNoUrls = text.replace(/https?:\/\/\S+/gi, m => ' '.repeat(m.length));
        const latRe = /[A-Za-z]{2,}/g;
        let lm;
        while ((lm = latRe.exec(textNoUrls)) !== null) {
          addIssue({ category: 'tech', severity: 'warn', shortTitle: `Латиница («${lm[0]}»)`, start: base + lm.index, end: base + lm.index + lm[0].length, paraIdx: p.index, text: lm[0], reason: 'Латиница в основном тексте (не в сноске).', suggest: 'Передайте кириллицей, а оригинал вынесите в сноску.' });
        }
      }
      if (modeCfg.enableImperial) {
        for (const h of findBounded(text, IMPERIAL_RE)) {
          addIssue({ category: 'tech', severity: 'warn', shortTitle: `Имперская мера («${h.text}»)`, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: 'Имперская единица измерения.', suggest: 'Переведите в метрическую систему, если это не идиома.' });
        }
      }

      // 8. Glossary Preset
      for (const r of (preset.glossary_forbidden || [])) {
        if (!r.find) continue;
        for (const h of findBounded(text, new RegExp(escapeRegex(r.find), 'gi'))) {
          const repl = r.replace ? preserveCase(h.text, r.replace) : undefined;
          addIssue({ category: 'glossary', severity: r.level || 'error', shortTitle: `Глоссарий: «${h.text}»`, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: r.suggest, suggest: r.suggest, replace: repl, chips: repl ? [repl] : [] });
        }
      }
      for (const r of (preset.narration_only_forbidden || [])) {
        if (!r.find) continue;
        for (const h of findBounded(text, new RegExp(escapeRegex(r.find), 'gi'))) {
          if (getSpanTypeAt(p.spans, h.start) !== 'narration') continue;
          const repl = r.replace ? preserveCase(h.text, r.replace) : undefined;
          addIssue({ category: 'glossary', severity: r.level || 'error', shortTitle: `Пресет: «${h.text}»`, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: r.suggest, suggest: r.suggest, replace: repl, chips: repl ? [repl] : [] });
        }
      }
      for (const r of (preset.dialogue_notes || [])) {
        if (!r.find) continue;
        for (const h of findBounded(text, new RegExp(escapeRegex(r.find), 'gi'))) {
          if (getSpanTypeAt(p.spans, h.start) !== 'dialogue') continue;
          addIssue({ category: 'glossary', severity: r.level || 'info', shortTitle: `Обращение «${h.text}»`, start: base + h.start, end: base + h.end, paraIdx: p.index, text: h.text, reason: r.suggest, suggest: r.suggest });
        }
      }
    }

    // Post-pass
    const wordsK = Math.max(totalWords / 1000, 0.25);

    if (litHits.length / wordsK > 3.5) {
      for (const h of litHits) addIssue({ category: 'ai', severity: 'warn', shortTitle: `Нейро-литературщина («${h.text}»)`, start: h.start, end: h.end, paraIdx: h.paraIdx, text: h.text, reason: `Повышенная плотность слов-маркеров ИИ (${litHits.length} шт.).`, suggest: 'Часть стоит вычистить.', canDelete: true });
    }

    for (let i = 0; i < grayNoiseHist.length; i++) {
      const c = grayNoiseHist[i];
      const near = (i > 0 && c.bIdx - grayNoiseHist[i - 1].bIdx <= 3) || (i + 1 < grayNoiseHist.length && grayNoiseHist[i + 1].bIdx - c.bIdx <= 3);
      if (near) addIssue({ category: 'noise', severity: 'warn', shortTitle: `Серый шум («${c.text}»)`, start: c.start, end: c.end, paraIdx: c.paraIdx, text: c.text, reason: 'Слово-паразит повторяется чаще 1 раза на 3–4 абзаца.', suggest: 'Удалите без потери смысла.', canDelete: true });
    }

    // Кластерный режим «Беспокойного тела»: одиночный жест — норма, срабатываем только при скоплении
    const restlessDense = restlessHist.length / wordsK > 4.0;
    for (let i = 0; i < restlessHist.length; i++) {
      const c = restlessHist[i];
      const near = (i > 0 && c.bIdx - restlessHist[i - 1].bIdx <= 2) || (i + 1 < restlessHist.length && restlessHist[i + 1].bIdx - c.bIdx <= 2);
      if (near || restlessDense) {
        addIssue({ category: 'noise', severity: 'warn', shortTitle: `Беспокойное тело («${c.text}»)`, start: c.start, end: c.end, paraIdx: c.paraIdx, text: c.text, reason: 'Скопление жестов-костылей (кивки, вздохи, хмурение) в соседних абзацах.', suggest: 'Убедитесь, что жест не дублирует смысл реплики.' });
      }
    }

    for (const [, hits] of sceneWarmth.entries()) {
      if (hits.length > 1) {
        for (let i = 1; i < hits.length; i++) {
          addIssue({ category: 'noise', severity: 'warn', shortTitle: `Анти-«тепло» (${hits.length}× в сцене)`, start: hits[i].start, end: hits[i].end, paraIdx: hits[i].paraIdx, text: hits[i].text, reason: `Корень «тепл-/гре-» встретился ${hits.length} раз(а) в одной сцене.`, suggest: 'Замените точной интонацией или действием.' });
        }
      }
    }

    if (dramaticTagHist.length >= 3) {
      for (let i = 0; i < dramaticTagHist.length; i++) {
        const near = (i > 0 && dramaticTagHist[i].bIdx - dramaticTagHist[i - 1].bIdx <= 2) && (i + 1 < dramaticTagHist.length && dramaticTagHist[i + 1].bIdx - dramaticTagHist[i].bIdx <= 2);
        if (near) {
          const h = dramaticTagHist[i];
          addIssue({ category: 'style', severity: 'info', shortTitle: `Перебор атрибуции («${h.text}»)`, start: h.start, end: h.end, paraIdx: h.paraIdx, text: h.text, reason: 'Несколько экспрессивных глаголов речи подряд («процедил/прошипел/рявкнул»).', suggest: 'Разбавьте нейтральным «сказал» или действием.' });
        }
      }
    }

    if (dashPunchlines.length / wordsK > 2.5) {
      for (const h of dashPunchlines) addIssue({ category: 'rhythm', severity: 'warn', shortTitle: 'Перебор «тире-панчлайнов»', start: h.start, end: h.end, paraIdx: h.paraIdx, text: h.text, reason: `Частые драматичные концовки абзацев через тире (${dashPunchlines.length} шт.).`, suggest: 'Сделайте часть концовок спокойнее.' });
    }

    // Кластерный радар авторского тире «—» (откалиброван под русский худлит, не трогает диалоги!)
    // В русском языке 1 авторское тире на абзац — норма; ловим только реальный перебор (2+ тире в 4+ абзацах подряд или плотность > 22/1000 сл.).
    const authorDashRate = totalAuthorDashes / wordsK;
    const heavyDashParas = authorDashParas.filter(item => item.dashes.length >= 2);
    const flaggedDashParas = new Set();

    let dashStreak = [];
    for (let i = 0; i < heavyDashParas.length; i++) {
      const cur = heavyDashParas[i];
      if (!dashStreak.length || cur.bIdx === dashStreak[dashStreak.length - 1].bIdx + 1) {
        dashStreak.push(cur);
      } else {
        if (dashStreak.length >= 4) dashStreak.forEach(x => flaggedDashParas.add(x.paraIdx));
        dashStreak = [cur];
      }
    }
    if (dashStreak.length >= 4) dashStreak.forEach(x => flaggedDashParas.add(x.paraIdx));

    if (totalAuthorDashes >= 10 && authorDashRate > 22) {
      for (const item of heavyDashParas) {
        flaggedDashParas.add(item.paraIdx);
      }
    }
    if (flaggedDashParas.size > 0) {
      for (const item of heavyDashParas) {
        if (!flaggedDashParas.has(item.paraIdx)) continue;
        const pObj = paragraphs[item.paraIdx];
        addIssue({
          category: 'ai',
          subKind: 'punct_ai',
          severity: 'info',
          isParaLevel: true,
          paraIdx: item.paraIdx,
          start: pObj.start,
          end: pObj.end,
          badge: `Частое тире (${item.dashes.length}×)`,
          shortTitle: 'Частое авторское тире «—» (совет)',
          text: pObj.text.slice(0, 120) + (pObj.text.length > 120 ? '…' : ''),
          highlights: item.dashes.map(d => ({ start: d.start, end: d.end })),
          reason: `В русском худлите тире — норма, но в этом отрывке авторское тире «—» встречается особенно плотно (${totalAuthorDashes} шт., ${authorDashRate.toFixed(1)}/1000 сл., по ${item.dashes.length} в абзаце).`,
          suggest: 'По желанию замените часть тире на запятую, двоеточие или точку (тире диалогов не затрагиваются).'
        });
      }
    }

    // Кластерный радар «Правила трёх» (X, Y и Z)
    const r3Rate = ruleOfThreeHits.length / wordsK;
    if ((ruleOfThreeHits.length >= 3 && r3Rate > 4.0) || ruleOfThreeHits.some((h, i) => i > 0 && h.bIdx - ruleOfThreeHits[i - 1].bIdx <= 1)) {
      for (const h of ruleOfThreeHits) {
        addIssue({
          category: 'ai',
          subKind: 'punct_ai',
          severity: 'info',
          shortTitle: '«Правило трёх» (приём ИИ)',
          start: h.start,
          end: h.end,
          paraIdx: h.paraIdx,
          text: h.text,
          reason: `Частые тройные перечисления однородных слов (${ruleOfThreeHits.length} шт. в тексте) — характерный ритмический шаблон ИИ.`,
          suggest: 'Часть троек сократите до двух точных деталей или перестройте фразу.'
        });
      }
    }

    const maxD = (preset.donor_code_overuse && preset.donor_code_overuse.max_per_chapter) || 2;
    for (const [dw, hits] of donorCounts.entries()) {
      if (hits.length > maxD) {
        for (let i = maxD; i < hits.length; i++) addIssue({ category: 'rhythm', severity: 'warn', shortTitle: `Повтор приёма («${hits[i].text}»)`, start: hits[i].start, end: hits[i].end, paraIdx: hits[i].paraIdx, text: hits[i].text, reason: `Яркий оборот использован ${hits.length} раз(а) в главе.`, suggest: 'Разнообразьте лексику.' });
      }
    }

    const flaggedMag = new Set();
    for (const [, hits] of stemWin.entries()) {
      if (hits.length < 3) continue;
      for (let i = 0; i < hits.length; i++) {
        const grp = [hits[i]];
        for (let j = i + 1; j < hits.length; j++) if (hits[j].bIdx - hits[i].bIdx <= 2) grp.push(hits[j]);
        if (grp.length >= 3) {
          for (const g of grp) {
            const mk = `${g.start}_${g.end}`;
            if (flaggedMag.has(mk)) continue;
            flaggedMag.add(mk);
            addIssue({ category: 'tautology', severity: 'info', shortTitle: `Слово-магнит («${g.word}» ${grp.length}×)`, start: g.start, end: g.end, paraIdx: g.paraIdx, text: g.word, reason: `Однокоренное слово встретилось ${grp.length} раза в 3 соседних абзацах.`, suggest: 'Чередуйте, если это не ключевой реквизит.' });
          }
        }
      }
    }

    // Footnotes validation
    const fnRep = { bodyNums: Array.from(bodyFootnotes.keys()), definedNums: Array.from(definedFootnotes.keys()), missingDefs: [], unusedDefs: [], hasInline: inlineFnCount > 0 };
    for (const num of fnRep.definedNums) if (!bodyFootnotes.has(num)) fnRep.unusedDefs.push(num);
    for (const [num, occs] of bodyFootnotes.entries()) {
      if (!definedFootnotes.has(num)) {
        fnRep.missingDefs.push(num);
        for (const occ of occs) addIssue({ category: 'tech', severity: 'error', shortTitle: `Нет расшифровки ${occ.raw}`, start: occ.start, end: occ.end, paraIdx: occ.paraIdx, text: occ.raw, reason: `Для сноски ${occ.raw} не найдена расшифровка.`, suggest: 'Добавьте пояснение внизу за «---».' });
      }
    }

    // Merge Layer 2 Deep AI Issues (строгая привязка по localStart/localEnd — работает в паре с Manuscript.reanchor)
    if (Array.isArray(deepAiIssues)) {
      for (const d of deepAiIssues) {
        if (!d || !d.quote) continue;
        const p = paragraphs[d.paraIndex];
        let idx = -1;
        if (p && typeof d.localStart === 'number' && typeof d.localEnd === 'number' && p.text.slice(d.localStart, d.localEnd) === d.quote) {
          idx = p.start + d.localStart;
        } else if (p && typeof d.localStart !== 'number') {
          const relPos = p.text.indexOf(d.quote);
          if (relPos !== -1) idx = p.start + relPos;
        }
        if (idx === -1 || !p) continue;
        addIssue({
          category: 'ai_deep',
          severity: d.severity || 'warn',
          shortTitle: d.title || 'Смысловой ИИ-аудит',
          start: idx,
          end: idx + d.quote.length,
          paraIdx: p.index,
          text: d.quote,
          reason: d.reason,
          suggest: d.suggest || 'Рекомендация ИИ-аудита.',
          replace: d.replace,
          factWarning: d.factWarning || '',
          chips: d.replace ? [d.replace] : []
        });
      }
    }

    // Merge Layer 2 Spelling Issues (строгий ИИ-корректор без правки стиля)
    if (Array.isArray(spellingIssues)) {
      const SPELL_KIND_LABELS = {
        ortho: 'Орфография',
        punct: 'Пунктуация',
        grammar: 'Грамматика',
        tense: 'Сбой времени'
      };
      for (const s of spellingIssues) {
        if (!s || !s.quote) continue;
        const p = paragraphs[s.paraIndex];
        let idx = -1;
        if (p && typeof s.localStart === 'number' && typeof s.localEnd === 'number' && p.text.slice(s.localStart, s.localEnd) === s.quote) {
          idx = p.start + s.localStart;
        } else if (p && typeof s.localStart !== 'number') {
          const relPos = p.text.indexOf(s.quote);
          if (relPos !== -1) idx = p.start + relPos;
        }
        if (idx === -1 || !p) continue;
        const kindLabel = SPELL_KIND_LABELS[s.kind] || 'Правописание';
        addIssue({
          category: 'spelling',
          subKind: s.kind || 'ortho',
          kindLabel,
          severity: s.severity || 'error',
          shortTitle: s.title || `${kindLabel}: «${s.quote.slice(0, 32)}»`,
          start: idx,
          end: idx + s.quote.length,
          paraIdx: p.index,
          text: s.quote,
          reason: s.reason || 'Ошибка правописания или грамматики.',
          suggest: s.rule ? `Правило: ${s.rule}` : (s.suggest || 'Примените корректорскую правку.'),
          replace: s.replace,
          chips: s.replace ? [s.replace] : []
        });
      }
    }

    // Sentence metrics & Transparent Synchronized Lab Report (Приоритет 2, Шаг 2.3)
    const lens = allSentenceMeta.map(x => x.wordCount);
    const avgLen = lens.length ? lens.reduce((a, b) => a + b, 0) / lens.length : 0;
    const variance = lens.length ? lens.reduce((acc, v) => acc + Math.pow(v - avgLen, 2), 0) / lens.length : 0;
    const burstiness = Math.sqrt(variance);

    const aiCoreIssues = issues.filter(i => i.category === 'ai' && i.subKind !== 'punct_ai');
    const aiPunctIssues = issues.filter(i => i.category === 'ai' && i.subKind === 'punct_ai');
    const aiPunctWarns = aiPunctIssues.filter(i => i.severity !== 'info').length;
    const aiPunctInfos = aiPunctIssues.filter(i => i.severity === 'info').length;
    const aiDeepIssues = issues.filter(i => i.category === 'ai_deep');
    const styleCalqueIssues = issues.filter(i => (i.category === 'style' || i.category === 'calque') && i.severity !== 'info');
    const noiseIssues = issues.filter(i => i.category === 'noise');
    const tautWarnIssues = issues.filter(i => i.category === 'tautology' && i.severity !== 'info');
    const tautInfoCount = issues.filter(i => i.category === 'tautology' && i.severity === 'info').length;
    const rhythmWarns = issues.filter(i => i.category === 'rhythm' && i.severity !== 'info').length;
    const techGlossaryErrors = issues.filter(i => (i.category === 'tech' || i.category === 'glossary') && i.severity === 'error').length;

    const aiRate = aiCoreIssues.length / wordsK;
    const aiDeepRate = aiDeepIssues.length / wordsK;
    const styleRate = issues.filter(i => i.category === 'style').length / wordsK;
    const calqueRate = issues.filter(i => i.category === 'calque' && i.severity !== 'info').length / wordsK;
    const styleCalqueRate = styleCalqueIssues.length / wordsK;
    const noiseRate = noiseIssues.length / wordsK;
    const tautRate = tautWarnIssues.length / wordsK;
    const rhythmWarnRate = rhythmWarns / wordsK;

    // Калиброванная прогрессивная формула (Шаг 2.5):
    // - 100/100 только на полностью чистом тексте без предупреждений
    // - Лёгкие заметки в пределах нормы снимают 1–2 б., сохраняя зелёный статус «Норма»
    // - Превышение нормы честно штрафуется с повышенными потолками для стиля/кальки (24) и повторов (20)
    const calcProgressivePen = (rate, norm, slopeAbove, maxPen, count) => {
      if (count === 0) return 0;
      if (rate <= norm) {
        if (rate >= norm * 0.35) return Math.min(2, Math.max(1, Math.round((rate / norm) * 2)));
        return count >= 2 ? 1 : 0;
      }
      return Math.min(maxPen, 2 + Math.round((rate - norm) * slopeAbove));
    };

    // 1) Следы ИИ (СТРОГО Слой 1 — Слой 2 выводится отдельной строкой, без двойного штрафа!)
    const aiCorePen = calcProgressivePen(aiRate, 1.5, 6.5, 35, aiCoreIssues.length);
    const aiPunctPen = Math.min(6, aiPunctWarns * 2 + Math.floor(aiPunctInfos / 2));
    const aiPen = Math.min(35, aiCorePen + aiPunctPen);
    const aiStatus = aiPen === 0 ? 'ok' : (aiRate <= 1.5 && aiPunctPen <= 2 ? 'minor' : (aiRate <= 4.5 ? 'warn' : 'err'));
    const aiCoreCount = aiCoreIssues.length;

    // 2) Ритм и волна фраз (разброс длины + сбои ритма) — до 20
    let burstPen = 0;
    if (lens.length >= 12) {
      if (burstiness < 4.2) burstPen = 12;
      else if (burstiness < 5.4) burstPen = 5;
    }
    const rhythmIssuesPen = calcProgressivePen(rhythmWarnRate, 2.0, 3.2, 12, rhythmWarns);
    const rhythmPen = Math.min(20, burstPen + rhythmIssuesPen);
    const rhythmStatus = rhythmPen === 0 ? 'ok' : (burstPen === 0 && rhythmWarnRate <= 2.0 ? 'minor' : (rhythmPen <= 9 ? 'warn' : 'err'));
    const rhythmVal = lens.length < 8
      ? `мало фраз (${lens.length})`
      : `разброс ${burstiness.toFixed(1)}${rhythmWarns ? ` · ${rhythmWarns} сб.` : ''}`;

    // 3) Стиль, канцелярит и калька — до 24
    const stylePen = calcProgressivePen(styleCalqueRate, 3.0, 3.0, 24, styleCalqueIssues.length);
    const styleStatus = stylePen === 0 ? 'ok' : (styleCalqueRate <= 3.0 ? 'minor' : (styleCalqueRate <= 7.0 ? 'warn' : 'err'));

    // 4) Мусор, фильтры и жесты — до 12
    const noisePen = calcProgressivePen(noiseRate, 8.0, 1.2, 12, noiseIssues.length);
    const noiseStatus = noisePen === 0 ? 'ok' : (noiseRate <= 8.0 ? 'minor' : (noiseRate <= 16.0 ? 'warn' : 'err'));

    // 5) Повторы и местоимения — до 20
    const tautPen = calcProgressivePen(tautRate, 5.0, 1.8, 20, tautWarnIssues.length);
    const tautStatus = tautPen === 0 ? 'ok' : (tautRate <= 5.0 ? 'minor' : (tautRate <= 11.0 ? 'warn' : 'err'));

    // 6) Типографика, Ё, мат и лор — НЕ штрафует индекс живости (отдельная техпроверка)
    const techStatus = techGlossaryErrors === 0 ? 'ok' : (techGlossaryErrors <= 3 ? 'warn' : 'err');
    const autoFixCount = issues.reduce((cnt, i) => (!i.autoFix || i.isParaLevel || i.replace === undefined) ? cnt : cnt + (i.text && i.text.startsWith('"') && i.replace.startsWith('«') ? 2 : 1), 0);

    const diagnosticRows = [
      {
        id: 'ai',
        label: 'Следы ИИ и штампы',
        sub: aiPunctIssues.length
          ? `клише, глянец + тире/3× (${aiPunctIssues.length}, макс. −6)`
          : 'клише, психо-глянец, пунктуация ИИ',
        value: `${aiRate.toFixed(1)} / 1000`,
        detail: aiPunctIssues.length ? `${aiCoreCount} шт. · пунктуация: ${aiPunctIssues.length}` : `${aiCoreCount} шт.`,
        norm: '≤ 1.5 / 1000',
        status: aiStatus,
        penalty: aiPen,
        maxPenalty: 35,
        affectsScore: true,
        cats: ['ai']
      },
      {
        id: 'rhythm',
        label: 'Ритм и волна фраз',
        sub: 'разброс длины, деепричастия, анафора',
        value: rhythmVal,
        detail: lens.length >= 8 ? `средн. ${avgLen.toFixed(1)} сл.` : 'нужно ≥ 8 фраз',
        norm: '≥ 5.4 · ≤ 2 сб./1000',
        status: rhythmStatus,
        penalty: rhythmPen,
        maxPenalty: 20,
        affectsScore: true,
        cats: ['rhythm']
      },
      {
        id: 'style',
        label: modeCfg.enableCalque ? 'Стиль, канцелярит и калька' : 'Канцелярит и стиль',
        sub: modeCfg.enableCalque ? 'канцелярит, бульварщина, калька, диалоги' : 'канцелярит, штампы, атрибуция',
        value: `${styleCalqueRate.toFixed(1)} / 1000`,
        detail: `${styleCalqueIssues.length} шт.`,
        norm: '≤ 3.0 / 1000',
        status: styleStatus,
        penalty: stylePen,
        maxPenalty: 24,
        affectsScore: true,
        cats: modeCfg.enableCalque ? ['style', 'calque'] : ['style']
      },
      {
        id: 'noise',
        label: 'Мусор, фильтры и жесты',
        sub: 'серый шум, фильтры, скопления жестов',
        value: `${noiseRate.toFixed(1)} / 1000`,
        detail: `${noiseIssues.length} шт.`,
        norm: '≤ 8.0 / 1000',
        status: noiseStatus,
        penalty: noisePen,
        maxPenalty: 12,
        affectsScore: true,
        cats: ['noise']
      },
      {
        id: 'tautology',
        label: 'Повторы и местоимения',
        sub: tautInfoCount ? `ближние, фокус (+${tautInfoCount} инфо/магнитов)` : 'ближние повторы, фокус, ярлыки',
        value: `${tautRate.toFixed(1)} / 1000`,
        detail: `${tautWarnIssues.length} шт.`,
        norm: '≤ 5.0 / 1000',
        status: tautStatus,
        penalty: tautPen,
        maxPenalty: 20,
        affectsScore: true,
        cats: ['tautology']
      },
      {
        id: 'tech',
        label: 'Типографика, Ё, мат и лор',
        sub: autoFixCount ? `авточистка в 1 клик: ${autoFixCount} испр.` : 'не снижает индекс живости',
        value: techGlossaryErrors === 0 ? 'Чисто' : `${techGlossaryErrors} ош.`,
        detail: 'техпроверка',
        norm: '0 ошибок',
        status: techStatus,
        penalty: 0,
        maxPenalty: 0,
        affectsScore: false,
        cats: ['tech', 'glossary']
      }
    ];

    const totalPenalty = diagnosticRows.reduce((acc, row) => acc + (row.affectsScore ? row.penalty : 0), 0);
    const aiRisk = Math.round(Math.min(100, Math.max(0, totalPenalty)));

    const sevRank = { error: 0, warn: 1, info: 2 };
    issues.sort((a, b) => a.start - b.start || sevRank[a.severity] - sevRank[b.severity]);

    return {
      paragraphs, issues, footnoteReport: fnRep,
      stats: {
        words: totalWords, chars: fullText.length, paragraphs: bodyParas.length,
        sentences: lens.length, avgLen, burstiness, sentenceMeta: allSentenceMeta,
        shortPct: lens.length ? Math.round((lens.filter(n => n <= 4).length / lens.length) * 100) : 0,
        medPct: lens.length ? Math.round((lens.filter(n => n >= 5 && n <= 24).length / lens.length) * 100) : 0,
        longPct: lens.length ? Math.round((lens.filter(n => n >= 25).length / lens.length) * 100) : 0,
        aiRisk, aiRate, styleRate, noiseRate, calqueRate, rhythmWarns,
        totalAuthorDashes, authorDashRate, ruleOfThreeCount: ruleOfThreeHits.length,
        diagnosticRows, autoFixCount, techGlossaryErrors,
        layer1IssuesCount: issues.filter(i => i.category !== 'ai_deep' && i.category !== 'spelling').length,
        autoProperNames: autoProper.names
      }
    };
  }


  K.Utils = {
    stemRu,
    isWordChar,
    escapeHtml,
    escapeRegex,
    preserveCase,
    checkYoHard,
    findBounded,
    decodeTextAuto,
    parseFb2Xml,
    extractDocxText
  };

  K.Engine = {
    parseParagraphSpans,
    getSpanTypeAt,
    splitSentences,
    detectAutoProperNouns,
    checkProfanityToken,
    analyzeText
  };
})(window.Kamerton = window.Kamerton || {});
