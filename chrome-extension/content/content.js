/**
 * Content Script — يعمل على arena.ai فقط.
 *
 * يضيف لوحة عائمة صغيرة (أسفل يمين الصفحة) لالتقاط مخرجات المحادثة:
 *  - جداول HTML        ← payload kind=table
 *  - صور                ← kind=image
 *  - رسوم SVG مضمّنة   ← kind=svg
 *  - كتل كود <pre>      ← kind=code
 *  - رسائل المحادثة    ← kind=richtext (مع الحفاظ على العناوين والقوائم)
 *
 * الإرسال يمر عبر Background (قائمة إعادة المحاولة الدائمة)، مع احتياطي
 * إرسال مباشر من الصفحة إن كان الـ runtime غير متاح.
 */
(function () {
  "use strict";

  if (window.__arenaCanvaInjected) return;
  window.__arenaCanvaInjected = true;

  const Extract = window.ArenaCanvaExtract;
  if (!Extract) return;

  const PANEL_ID = "arena-canva-panel";
  const MESSAGE_SELECTORS = [
    "[data-message-id]",
    '[data-testid*="message" i]',
    '[class*="message" i]',
    "article",
    '[role="article"]',
  ];

  let captured = []; // [{payload, fingerprint, sent}]
  let statusText = "جاهز. اضغط «مسح الصفحة» لالتقاط المخرجات.";
  let dirtySinceScan = false;

  // ── المسح ──────────────────────────────────────────────────────────────────

  function scanPage() {
    const found = [];
    const seen = new Set(captured.map((c) => c.fingerprint));
    const push = (payload) => {
      const fp = Extract.payloadFingerprint(payload);
      if (seen.has(fp)) return;
      seen.add(fp);
      found.push({ payload: payload, fingerprint: fp, sent: false });
    };

    // جداول
    document.querySelectorAll("table").forEach((tableEl) => {
      try {
        const table = Extract.tableFromDom(tableEl);
        if (table.headers.length || table.rows.length) {
          push(
            Extract.buildPayload({
              kind: "table",
              table: table,
              title: table.caption || "جدول من Arena",
              meta: { url: location.href },
            }),
          );
        }
      } catch {
        /* جدول واحد معطوب لا يوقف بقية المسح */
      }
    });

    // صور
    document.querySelectorAll("img").forEach((imgEl) => {
      try {
        const info = Extract.imageFromDom(imgEl);
        if (info) {
          push(
            Extract.buildPayload({
              kind: "image",
              imageUrl: info.imageUrl,
              imageDataUrl: info.imageDataUrl,
              imageAlt: info.imageAlt,
              width: info.width,
              height: info.height,
              title: info.imageAlt || "صورة من Arena",
              meta: { url: location.href },
            }),
          );
        }
      } catch { /* تجاهل */ }
    });

    // SVG مضمن (رسوم بيانية/توضيحية — نستبعد أيقونات الواجهة)
    document.querySelectorAll("svg").forEach((svgEl) => {
      try {
        if (!Extract.isUsableSvg(svgEl)) return;
        const info = Extract.svgFromDom(svgEl);
        if (info.svg && info.svg.length > 80) {
          push(
            Extract.buildPayload({
              kind: "svg",
              svg: info.svg,
              width: info.width,
              height: info.height,
              title: "رسم SVG من Arena",
              meta: { url: location.href },
            }),
          );
        }
      } catch { /* تجاهل */ }
    });

    // كتل كود
    document.querySelectorAll("pre").forEach((preEl) => {
      try {
        if (preEl.closest("table")) return;
        const codeText = Extract.textOf(preEl);
        if (codeText.length < 3) return;
        push(
          Extract.buildPayload({
            kind: "code",
            code: { language: Extract.languageFromPre(preEl), code: codeText },
            title: "كود من Arena",
            meta: { url: location.href },
          }),
        );
      } catch { /* تجاهل */ }
    });

    // رسائل المحادثة (نصوص منسقة)
    const containers = new Set();
    for (const selector of MESSAGE_SELECTORS) {
      document.querySelectorAll(selector).forEach((el) => containers.add(el));
      if (containers.size >= 40) break;
    }
    // إزالة الحاويات المتداخلة: أبقِ الأعمق فقط لكل سلسلة احتواء.
    const containerList = [...containers].filter(
      (el) => ![...containers].some((other) => other !== el && other.contains(el)),
    );
    for (const el of containerList.slice(0, 40)) {
      try {
        const text = Extract.textOf(el);
        if (text.length < 40) continue;
        const blocks = Extract.blocksFromDom(el);
        if (blocks.length) {
          push(
            Extract.buildPayload({
              kind: "richtext",
              richText: blocks,
              text: text,
              title: text.split("\n")[0].slice(0, 80),
              meta: { url: location.href },
            }),
          );
        }
      } catch { /* تجاهل */ }
    }

    captured = captured.concat(found);
    dirtySinceScan = false;
    return found;
  }

  // ── الإرسال ────────────────────────────────────────────────────────────────

  async function getBridgeSettings() {
    try {
      const result = await chrome.storage.local.get("arenaCanvaSettings");
      const saved = (result && result.arenaCanvaSettings) || {};
      return {
        bridgeUrl: String(saved.bridgeUrl || "http://localhost:8787").replace(/\/+$/, ""),
        bridgeToken: String(saved.bridgeToken || ""),
      };
    } catch {
      return { bridgeUrl: "http://localhost:8787", bridgeToken: "" };
    }
  }

  async function sendDirect(payload) {
    const settings = await getBridgeSettings();
    const headers = { "Content-Type": "application/json" };
    if (settings.bridgeToken) headers["x-bridge-token"] = settings.bridgeToken;
    const res = await fetch(settings.bridgeUrl + "/api/payloads", {
      method: "POST",
      headers: headers,
      body: JSON.stringify({ version: 1, payload: payload }),
    });
    if (!res.ok) throw new Error("Bridge رد بـ " + res.status);
    return res.json();
  }

  async function sendPayload(payload) {
    // المسار الأساسي: Background بقائمة إعادة المحاولة الدائمة.
    try {
      const response = await chrome.runtime.sendMessage({
        type: "SEND_PAYLOAD",
        payload: payload,
      });
      if (response && response.ok) return response;
      throw new Error((response && response.error) || "فشل غير معروف من الخلفية");
    } catch (err) {
      // احتياطي: إرسال مباشر (host_permissions تسمح بالاتصال بـ localhost)
      console.warn("[ArenaCanva] فشل مسار الخلفية، محاولة مباشرة:", err);
      return sendDirect(payload);
    }
  }

  async function sendItems(items) {
    let sent = 0;
    let failed = 0;
    for (const item of items) {
      try {
        await sendPayload(item.payload);
        item.sent = true;
        sent += 1;
      } catch (err) {
        failed += 1;
        item.error = err instanceof Error ? err.message : String(err);
      }
    }
    return { sent: sent, failed: failed };
  }

  // ── اللوحة العائمة ─────────────────────────────────────────────────────────

  function kindLabel(kind) {
    const labels = {
      text: "نص",
      richtext: "نص منسق",
      table: "جدول",
      image: "صورة",
      svg: "SVG",
      json: "JSON",
      code: "كود",
      mixed: "مختلط",
    };
    return labels[kind] || kind;
  }

  function ensurePanel() {
    let panel = document.getElementById(PANEL_ID);
    if (panel) return panel;
    panel = document.createElement("div");
    panel.id = PANEL_ID;
    panel.setAttribute("dir", "auto");
    document.documentElement.appendChild(panel);
    renderPanel();
    return panel;
  }

  function renderPanel() {
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    const pending = captured.filter((c) => !c.sent).length;
    const listHtml = captured
      .map((item, i) => {
        const title = (item.payload.title || item.payload.kind || "").replace(/</g, "&lt;");
        return (
          '<div class="ac-row" data-index="' + i + '">' +
          '<input type="checkbox" class="ac-check" ' + (item.sent ? "disabled checked" : "checked") + ">" +
          '<span class="ac-badge">' + kindLabel(item.payload.kind) + "</span>" +
          '<span class="ac-title" title="' + title + '">' + title + "</span>" +
          (item.sent
            ? '<span class="ac-sent">✓ أُرسل</span>'
            : item.error
              ? '<span class="ac-error" title="' + String(item.error).replace(/"/g, "&quot;") + '">✗ فشل</span>'
              : '<button class="ac-send-one" data-index="' + i + '">إرسال</button>') +
          "</div>"
        );
      })
      .join("");

    panel.innerHTML =
      '<div class="ac-head">' +
      '<span class="ac-logo">Arena → Canva</span>' +
      '<button class="ac-icon-btn" id="ac-collapse" title="تصغير/توسيع">–</button>' +
      "</div>" +
      '<div class="ac-body">' +
      '<div class="ac-actions">' +
      '<button id="ac-scan">مسح الصفحة</button>' +
      '<button id="ac-send-all" ' + (pending ? "" : "disabled") + ">إرسال الكل (" + pending + ")</button>" +
      "</div>" +
      '<div class="ac-status">' + statusText.replace(/</g, "&lt;") + "</div>" +
      (captured.length
        ? '<div class="ac-list">' + listHtml + "</div>"
        : '<div class="ac-empty">لم يُلتقط شيء بعد. جرّب زر «مسح الصفحة».</div>') +
      '<div class="ac-hint">الإرسال عبر الجسر المحلي — عند انقطاعه تُحفظ الحمولات وتُعاد تلقائياً.</div>' +
      "</div>";

    const collapseBtn = panel.querySelector("#ac-collapse");
    collapseBtn.addEventListener("click", () => {
      const body = panel.querySelector(".ac-body");
      const collapsed = body.style.display === "none";
      body.style.display = collapsed ? "" : "none";
      collapseBtn.textContent = collapsed ? "–" : "+";
    });

    panel.querySelector("#ac-scan").addEventListener("click", async () => {
      statusText = "جارٍ مسح الصفحة...";
      renderPanel();
      const found = scanPage();
      statusText =
        "التُقط " + found.length + " عنصراً جديداً (المجموع " + captured.length + ").";
      renderPanel();
    });

    const sendAllBtn = panel.querySelector("#ac-send-all");
    if (sendAllBtn) {
      sendAllBtn.addEventListener("click", async () => {
        const checks = panel.querySelectorAll(".ac-check");
        const selected = captured.filter((c, i) => !c.sent && checks[i] && checks[i].checked);
        statusText = "جارٍ الإرسال (" + selected.length + ")...";
        renderPanel();
        const res = await sendItems(selected);
        statusText =
          "أُرسل " + res.sent + " بنجاح" + (res.failed ? "، فشل " + res.failed + " (سيُعاد تلقائياً عبر قائمة الخلفية)" : "") + ".";
        renderPanel();
      });
    }

    panel.querySelectorAll(".ac-send-one").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const item = captured[Number(btn.getAttribute("data-index"))];
        if (!item) return;
        btn.textContent = "...";
        const res = await sendItems([item]);
        statusText = res.sent ? "أُرسل «" + (item.payload.title || "") + "»." : "فشل الإرسال — تأكد أن الجسر يعمل.";
        renderPanel();
      });
    });
  }

  function setStatus(text) {
    statusText = text;
    renderPanel();
  }

  // ── أحداث خارجية ───────────────────────────────────────────────────────────

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    (async () => {
      try {
        if (!message || typeof message.type !== "string") {
          sendResponse({ ok: false, error: "رسالة فارغة" });
          return;
        }
        if (message.type === "PING") {
          sendResponse({ ok: true, captured: captured.length });
        } else if (message.type === "SCAN_PAGE") {
          ensurePanel();
          const found = scanPage();
          setStatus("التُقط " + found.length + " عنصراً جديداً (المجموع " + captured.length + ").");
          sendResponse({ ok: true, found: found.length, total: captured.length });
        } else if (message.type === "SCAN_AND_SEND") {
          ensurePanel();
          const found = scanPage();
          const toSend = captured.filter((c) => !c.sent);
          const res = await sendItems(toSend);
          setStatus(
            "مسح: " + found.length + " جديد. إرسال: " + res.sent + " نجح، " + res.failed + " فشل.",
          );
          sendResponse({ ok: true, found: found.length, sent: res.sent, failed: res.failed });
        } else if (message.type === "SEND_SELECTION") {
          const selection = window.getSelection ? String(window.getSelection()) : "";
          if (!selection.trim()) {
            sendResponse({ ok: false, error: "لا نص محدد" });
            return;
          }
          const payload = Extract.buildPayload({
            kind: "text",
            text: selection.trim(),
            title: selection.trim().split("\n")[0].slice(0, 80),
            meta: { url: location.href, selection: true },
          });
          const entry = { payload: payload, fingerprint: Extract.payloadFingerprint(payload), sent: false };
          captured.push(entry);
          const res = await sendItems([entry]);
          ensurePanel();
          setStatus(res.sent ? "أُرسل النص المحدد إلى الجسر." : "فشل إرسال النص المحدد (سيُعاد تلقائياً).");
          sendResponse({ ok: res.sent === 1, sent: res.sent, failed: res.failed });
        } else {
          sendResponse({ ok: false, error: "نوع غير معروف: " + message.type });
        }
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  });

  // تنبيه عند ظهور محتوى جديد دون مسح تلقائي (توفيراً للأداء ولسياق المستخدم)
  let debounceTimer = null;
  const observer = new MutationObserver(() => {
    if (debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (!dirtySinceScan) {
        dirtySinceScan = true;
        const panel = document.getElementById(PANEL_ID);
        if (panel && !panel.querySelector(".ac-body")?.style.display.includes("none")) {
          setStatus("ظهر محتوى جديد في الصفحة — اضغط «مسح الصفحة» لالتقاطه.");
        }
      }
    }, 1500);
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // إظهار اللوحة فوراً بلا مسح تلقائي
  if (document.body) ensurePanel();
  else document.addEventListener("DOMContentLoaded", () => ensurePanel(), { once: true });
})();
