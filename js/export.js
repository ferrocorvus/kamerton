/* ==========================================================================
   КАМЕРТОН — ЭКСПОРТ ЧИСТОВИКА И ОТЧЁТА (js/export.js, Шаг 4.1)
   Генерация валидного Word (.docx) без внешних библиотек (ZIP Store + UTF-8)
   и скачивание .md / .txt / .json.
   ========================================================================== */
(function (K) {
  'use strict';

  const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
    return n;
  });

  function buildZipStore(files) {
    const local = [];
    const central = [];
    const utf8 = new TextEncoder();
    let offset = 0;
    let directorySize = 0;

    for (const [file, xml] of Object.entries(files)) {
      const bytes = utf8.encode(xml);
      const name = utf8.encode(file);
      let crc = 0xffffffff;
      for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);

      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true);
      h.setUint16(4, 20, true);
      h.setUint16(12, 33, true); // 1980-01-01
      h.setUint32(14, (crc ^ 0xffffffff) >>> 0, true);
      h.setUint32(18, bytes.length, true);
      h.setUint32(22, bytes.length, true);
      h.setUint16(26, name.length, true);
      local.push(h, name, bytes);

      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true);
      c.setUint16(4, 20, true);
      new Uint8Array(c.buffer).set(new Uint8Array(h.buffer, 4), 6);
      c.setUint32(42, offset, true);
      central.push(c, name);

      offset += 30 + name.length + bytes.length;
      directorySize += 46 + name.length;
    }

    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, central.length / 2, true);
    end.setUint16(10, central.length / 2, true);
    end.setUint32(12, directorySize, true);
    end.setUint32(16, offset, true);

    return new Blob([...local, ...central, end], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    });
  }

  function docx(text) {
    const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    const esc = (K.Utils && K.Utils.escapeHtml)
      ? K.Utils.escapeHtml
      : (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    const body = String(text || '')
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
      .split(/\r?\n/)
      .map(line => {
        const runs = line.split('\t').map(part => `<w:t xml:space="preserve">${esc(part)}</w:t>`).join('<w:tab/>');
        return `<w:p><w:r>${runs}</w:r></w:p>`;
      })
      .join('');

    return buildZipStore({
      '[Content_Types].xml': xml + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      '_rels/.rels': xml + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      'word/document.xml': xml + `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr/></w:body></w:document>`
    });
  }

  function download(text, name, ext) {
    const mime = { md: 'text/markdown', txt: 'text/plain', json: 'application/json' }[ext] || 'text/plain';
    const blob = ext === 'docx' ? docx(text) : new Blob([text], { type: `${mime};charset=utf-8` });
    const safeName = (String(name || 'Камертон').trim() || 'Камертон').replace(/[<>:"/\\|?*]/g, '_');
    const link = document.createElement('a');
    link.download = `${safeName}.${ext}`;
    link.href = URL.createObjectURL(blob);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  K.Export = { docx, download };
})(window.Kamerton = window.Kamerton || {});
