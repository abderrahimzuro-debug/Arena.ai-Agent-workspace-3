/**
 * منطق استخراج مخرجات محادثة Arena من DOM — دوال نقية قدر الإمكان.
 *
 * لا تعتمد على بنية DOM محددة جداً لـ arena.ai (التي تتغير كثيراً)؛ بدلاً
 * من ذلك تبحث عن العناصر الدلالية العامة: table / img / svg / pre /
 * حاويات الرسائل، وتحوّل كل واحد إلى ArenaPayload موحدة.
 *
 * تعمل في Content Script (global ArenaCanvaExtract) وفي Node للاختبارات
 * (الدوال النقية مثل buildPayload وnormalizeTableData لا تحتاج DOM).
 */
(function (global) {
  "use strict";

  function createId(prefix) {
    prefix = prefix || "pl";
    if (global.crypto && typeof global.crypto.randomUUID === "function") {
      return prefix + "_" + global.crypto.randomUUID();
    }
    return (
      prefix +
      "_" +
      Date.now().toString(36) +
      "-" +
      Math.random().toString(36).slice(2, 10)
    );
  }

  function simpleHash(input) {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < input.length; i++) {
      const ch = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (
      (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0")
    );
  }

  /** توحيد جدول: الترويسة تحدّد العرض، حشو الناقص وقصّ الزائد. */
  function normalizeTableData(headers, rows) {
    const cleanHeaders = (headers || []).map((h) => String(h == null ? "" : h).trim());
    const cleanRows = (rows || []).map((r) =>
      (r || []).map((c) => String(c == null ? "" : c).trim()),
    );
    const width =
      cleanHeaders.length > 0
        ? cleanHeaders.length
        : cleanRows.reduce((m, r) => Math.max(m, r.length), 1);
    const pad = (arr) => {
      const out = arr.slice(0, width);
      while (out.length < width) out.push("");
      return out;
    };
    return { headers: pad(cleanHeaders), rows: cleanRows.map(pad) };
  }

  function inferKind(p) {
    const present = [];
    if (p.table) present.push("table");
    if (p.svg) present.push("svg");
    if (p.imageUrl || p.imageDataUrl) present.push("image");
    if (p.code && p.code.code) present.push("code");
    if (p.json !== undefined) present.push("json");
    if (p.richText && p.richText.length) present.push("richtext");
    if (p.text) present.push("text");
    if (present.length === 0) return "text";
    if (present.length > 1) return "mixed";
    return present[0];
  }

  /**
   * بناء ArenaPayload من حقول خام ملتقطة. يطابق شكل @arena-canva/shared.
   * fields: {kind?, title?, text?, richText?, table?, imageUrl?, imageDataUrl?,
   *          imageAlt?, svg?, code?, json?, html?, width?, height?, meta?}
   */
  function buildPayload(fields) {
    fields = fields || {};
    const payload = {
      id: fields.id || createId(),
      kind: fields.kind || "text",
      title: fields.title || "",
      createdAt: new Date().toISOString(),
      source: "chrome-extension",
    };
    if (fields.text != null) payload.text = fields.text;
    if (fields.richText) payload.richText = fields.richText;
    if (fields.html) payload.html = fields.html.slice(0, 2000000);
    if (fields.table) {
      payload.table = normalizeTableData(fields.table.headers, fields.table.rows);
      if (fields.table.caption) payload.table.caption = fields.table.caption;
    }
    if (fields.imageUrl) payload.imageUrl = fields.imageUrl;
    if (fields.imageDataUrl) payload.imageDataUrl = fields.imageDataUrl;
    if (fields.imageAlt) payload.imageAlt = fields.imageAlt;
    if (fields.svg) payload.svg = fields.svg;
    if (fields.code) payload.code = fields.code;
    if (fields.json !== undefined) payload.json = fields.json;
    if (typeof fields.width === "number") payload.width = fields.width;
    if (typeof fields.height === "number") payload.height = fields.height;
    if (fields.meta) payload.meta = fields.meta;

    if (!fields.kind || payload.kind === "mixed") payload.kind = inferKind(payload);

    if (!payload.title) {
      payload.title =
        (payload.table && payload.table.caption) ||
        (payload.text || "").trim().split("\n")[0].slice(0, 80) ||
        (payload.richText && payload.richText[0] && payload.richText[0].text.slice(0, 80)) ||
        (payload.code && payload.code.code.split("\n")[0].slice(0, 80)) ||
        payload.kind + " payload";
    }
    return payload;
  }

  /** بصمة محتوى الحمولة لإزالة التكرار عند المسح المتكرر. */
  function payloadFingerprint(payload) {
    const core =
      payload.table
        ? "table:" + JSON.stringify(payload.table)
        : payload.svg
          ? "svg:" + payload.svg
          : payload.imageUrl || payload.imageDataUrl
            ? "image:" + (payload.imageUrl || payload.imageDataUrl).slice(0, 500)
            : payload.code
              ? "code:" + payload.code.code
              : "text:" + (payload.text || (payload.richText || []).map((b) => b.text).join("\n"));
    return simpleHash(core);
  }

  // ── مستخرجات DOM (تعمل فقط داخل صفحة) ─────────────────────────────────────

  function textOf(el) {
    if (!el) return "";
    return (el.innerText || el.textContent || "").replace(/\u00a0/g, " ").trim();
  }

  function tableFromDom(tableEl) {
    const captionEl = tableEl.querySelector("caption");
    const caption = captionEl ? textOf(captionEl) : "";
    let headers = [];
    const headCells = tableEl.querySelectorAll("thead th, thead td");
    if (headCells.length) {
      headers = Array.prototype.map.call(headCells, (c) => textOf(c));
    }
    const rows = [];
    const bodyRows = tableEl.querySelectorAll("tbody tr");
    const rowEls = bodyRows.length ? bodyRows : tableEl.querySelectorAll("tr");
    Array.prototype.forEach.call(rowEls, (tr, idx) => {
      const cells = tr.querySelectorAll("th, td");
      if (!cells.length) return;
      const values = Array.prototype.map.call(cells, (c) => textOf(c));
      const isHeaderRow = Array.prototype.some.call(
        cells,
        (c) => c.tagName && c.tagName.toLowerCase() === "th",
      );
      if (!headers.length && (idx === 0 || isHeaderRow) && values.some(Boolean)) {
        // أول صف إن كان فيه th فهو الترويسة؛ وإلا صف بيانات عادي.
        if (isHeaderRow) {
          headers = values;
          return;
        }
      }
      rows.push(values);
    });
    if (!headers.length && rows.length) {
      // بلا ترويسة صريحة: عمود١..عمودN من أطول صف
      const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
      headers = [];
      for (let i = 0; i < width; i++) headers.push("عمود " + (i + 1));
    }
    return { caption: caption || undefined, headers: headers, rows: rows };
  }

  function isUsableSvg(svgEl) {
    const rect = typeof svgEl.getBoundingClientRect === "function" ? svgEl.getBoundingClientRect() : null;
    const w = rect ? rect.width : 0;
    const h = rect ? rect.height : 0;
    const cls = (svgEl.getAttribute && svgEl.getAttribute("class")) || "";
    const looksIcon = /icon|avatar|spinner|logo/i.test(cls);
    // أيقونات الواجهة الصغيرة تُستبعد؛ الرسوم البيانية الكبيرة تُقبل دائماً.
    if (w >= 80 || h >= 80) return true;
    if (looksIcon) return false;
    return w >= 48 && h >= 48;
  }

  function svgFromDom(svgEl) {
    let markup = new XMLSerializer().serializeToString(svgEl);
    if (!/xmlns\s*=/.test(markup)) {
      markup = markup.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    const rect = svgEl.getBoundingClientRect();
    return {
      svg: markup,
      width: Math.round(rect.width) || undefined,
      height: Math.round(rect.height) || undefined,
    };
  }

  function imageFromDom(imgEl) {
    const src = imgEl.currentSrc || imgEl.src || "";
    if (!src) return null;
    // blob: لا يمكن لـ Canva جلبها لاحقاً — نلتقطها لكن نعلّم المصدر.
    const rect = imgEl.getBoundingClientRect();
    const w = imgEl.naturalWidth || Math.round(rect.width);
    const h = imgEl.naturalHeight || Math.round(rect.height);
    if (w && w < 80 && h && h < 80) return null; // أفاتار/أيقونة
    return {
      imageUrl: src.startsWith("data:") ? undefined : src,
      imageDataUrl: src.startsWith("data:") ? src : undefined,
      imageAlt: imgEl.alt || "",
      width: w || undefined,
      height: h || undefined,
    };
  }

  function blocksFromDom(container) {
    const blocks = [];
    const selector = "h1,h2,h3,h4,p,li,blockquote,pre";
    const els = container.querySelectorAll(selector);
    Array.prototype.forEach.call(els, (el) => {
      const tag = el.tagName.toLowerCase();
      const text = textOf(el);
      if (!text) return;
      // تجنّب تكرار li داخل ul عند وجود عناصر أبناء أيضاً: li نفسه يكفي.
      if (tag === "pre") blocks.push({ type: "code", text: text });
      else if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4") {
        blocks.push({
          type: "heading",
          text: text,
          level: tag === "h1" ? 1 : tag === "h2" ? 2 : 3,
        });
      } else if (tag === "li") blocks.push({ type: "list-item", text: text });
      else if (tag === "blockquote") blocks.push({ type: "quote", text: text });
      else blocks.push({ type: "paragraph", text: text });
    });
    return blocks;
  }

  function languageFromPre(preEl) {
    const cls = (preEl.getAttribute && preEl.getAttribute("class")) || "";
    const match = /language-([\w-]+)/.exec(cls);
    return match ? match[1] : undefined;
  }

  const api = {
    createId: createId,
    simpleHash: simpleHash,
    normalizeTableData: normalizeTableData,
    inferKind: inferKind,
    buildPayload: buildPayload,
    payloadFingerprint: payloadFingerprint,
    textOf: textOf,
    tableFromDom: tableFromDom,
    isUsableSvg: isUsableSvg,
    svgFromDom: svgFromDom,
    imageFromDom: imageFromDom,
    blocksFromDom: blocksFromDom,
    languageFromPre: languageFromPre,
  };
  global.ArenaCanvaExtract = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof self !== "undefined" ? self : globalThis);
