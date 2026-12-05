/**
 * Popup الإضافة: إعدادات الجسر، اختبار الاتصال، حالة قائمة الانتظار،
 * ومسح سريع لصفحة Arena النشطة.
 */
"use strict";

const $ = (id) => document.getElementById(id);
const DEFAULT_BRIDGE_URL = "http://localhost:8787";

function setHealth(state, text) {
  const dot = $("health-dot");
  dot.className = "dot" + (state === "ok" ? " dot-ok" : state === "bad" ? " dot-bad" : "");
  if (text) $("health-text").textContent = text;
}

async function runtimeSend(message) {
  return chrome.runtime.sendMessage(message);
}

async function loadSettings() {
  try {
    const res = await runtimeSend({ type: "GET_SETTINGS" });
    if (res && res.settings) {
      $("bridge-url").value = res.settings.bridgeUrl || DEFAULT_BRIDGE_URL;
      $("bridge-token").value = res.settings.bridgeToken || "";
      return res.settings;
    }
  } catch {
    /* الخلفية غير جاهزة — قيم افتراضية */
  }
  $("bridge-url").value = DEFAULT_BRIDGE_URL;
  return { bridgeUrl: DEFAULT_BRIDGE_URL, bridgeToken: "" };
}

async function refreshStatus() {
  try {
    const res = await runtimeSend({ type: "GET_STATUS" });
    if (res && res.ok) {
      $("pending-count").textContent = String(res.pending);
      return res;
    }
  } catch {
    /* تجاهل */
  }
  $("pending-count").textContent = "؟";
  return null;
}

async function testConnection(settings) {
  setHealth("unknown", "جارٍ اختبار الاتصال بالجسر...");
  try {
    const headers = {};
    if (settings.bridgeToken) headers["x-bridge-token"] = settings.bridgeToken;
    const res = await fetch(settings.bridgeUrl.replace(/\/+$/, "") + "/health", { headers: headers });
    if (!res.ok) throw new Error("رد الجسر بـ HTTP " + res.status);
    const auth = await fetch(settings.bridgeUrl.replace(/\/+$/, "") + "/api/payloads?limit=1", { headers: headers });
    if (!auth.ok) throw new Error("فشل التحقق من الرمز: HTTP " + auth.status);
    const body = await res.json();
    const pending = body.payloads && typeof body.payloads.pending === "number" ? body.payloads.pending : "?";
    setHealth(
      "ok",
      "الجسر يعمل ✓ — Canva: " +
        (body.canvaConnected ? "متصل" : body.canvaConfigured ? "مهيأ (يحتاج OAuth)" : "غير مهيأ بعد") +
        " — حمولات منتظرة في الجسر: " + pending,
    );
    return true;
  } catch (err) {
    setHealth(
      "bad",
      "تعذّر الاتصال بالجسر. تحقّق من العنوان والإذن وحالة الخادم. (" +
        (err instanceof Error ? err.message : String(err)) + ")",
    );
    return false;
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  const settings = await loadSettings();
  await refreshStatus();
  await testConnection(settings);

  $("save-btn").addEventListener("click", async () => {
    const bridgeUrl = $("bridge-url").value.trim().replace(/\/+$/, "") || DEFAULT_BRIDGE_URL;
    const bridgeToken = $("bridge-token").value.trim();
    let saved = { bridgeUrl: bridgeUrl, bridgeToken: bridgeToken };
    try {
      const url = new URL(bridgeUrl);
      const local = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
      if ((url.protocol !== "https:" && !local) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
        throw new Error("استخدم عنوان HTTPS أصلياً فقط، أو HTTP محلياً للتطوير.");
      }
      if (url.protocol === "https:") {
        const granted = await chrome.permissions.request({ origins: ["https://" + url.hostname + "/*"] });
        if (!granted) throw new Error("يجب السماح للإضافة بالاتصال بعنوان الجسر.");
      }
      const res = await runtimeSend({ type: "SET_SETTINGS", settings: saved });
      if (res && res.settings) saved = res.settings;
    } catch (err) {
      $("health-text").textContent = "فشل حفظ الإعدادات أو منح الإذن: " + (err instanceof Error ? err.message : String(err));
      return;
    }
    $("bridge-url").value = saved.bridgeUrl;
    await refreshStatus();
    await testConnection(saved);
  });

  $("retry-btn").addEventListener("click", async () => {
    $("action-text").textContent = "جارٍ إعادة محاولة الإرسال...";
    try {
      const res = await runtimeSend({ type: "FLUSH_QUEUE" });
      if (res && res.ok) {
        $("action-text").textContent =
          "النتيجة: نجح " + res.summary.succeeded + "، فشل/مؤجل " + res.summary.failed + "، مات " + res.summary.dead + ".";
      } else {
        $("action-text").textContent = "خطأ: " + ((res && res.error) || "غير معروف");
      }
    } catch (err) {
      $("action-text").textContent = "خطأ: " + (err instanceof Error ? err.message : String(err));
    }
    await refreshStatus();
  });

  $("scan-btn").addEventListener("click", async () => {
    $("action-text").textContent = "جارٍ مسح تبويب Arena النشط...";
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = tabs && tabs[0];
      if (!tab || !tab.id) throw new Error("لا تبويب نشط");
      if (!/^https:\/\/([^/]+\.)?arena\.ai\//.test(tab.url || "")) {
        $("action-text").textContent = "التبويب النشط ليس صفحة Arena. افتح محادثة arena.ai أولاً.";
        return;
      }
      const res = await chrome.tabs.sendMessage(tab.id, { type: "SCAN_AND_SEND" });
      if (res && res.ok) {
        $("action-text").textContent =
          "التُقط " + res.found + " جديداً؛ أُرسل " + res.sent + " بنجاح، فشل " + res.failed + ".";
      } else {
        $("action-text").textContent = "خطأ: " + ((res && res.error) || "غير معروف");
      }
    } catch (err) {
      $("action-text").textContent =
        "تعذّر الوصول إلى محتوى الصفحة (أعد تحميلها ثم جرّب): " + (err instanceof Error ? err.message : String(err));
    }
    await refreshStatus();
  });
});
