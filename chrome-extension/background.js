/**
 * Service Worker (Background) — عقل الإضافة.
 *
 * المسؤوليات:
 *  - قائمة إعادة المحاولة الدائمة في chrome.storage.local: أي حمولة لم تصل
 *    إلى الجسر (Bridge) بسبب إيقاف الخادم/انقطاع الشبكة تبقى وتُعاد تلقائياً
 *    كل دقيقة عبر Alarm، وعند كل إقلاع/رسالة جديدة.
 *  - الإرسال الفعلي إلى http://localhost:8787/api/payloads
 *  - قوائم السياق والاختصارات، وشارة (Badge) بعدد المنتظِر في الأيقونة.
 */
"use strict";

importScripts("lib/queue.js");

const ArenaCanvaQueue = globalThis.ArenaCanvaQueue;
const QUEUE_KEY = "arenaCanvaQueueItems";
const SETTINGS_KEY = "arenaCanvaSettings";
const DEFAULT_BRIDGE_URL = "http://localhost:8787";
const FLUSH_ALARM = "arena-canva-flush";

let queue = null;

async function getSettings() {
  const result = await chrome.storage.local.get(SETTINGS_KEY);
  const saved = (result && result[SETTINGS_KEY]) || {};
  return {
    bridgeUrl: String(saved.bridgeUrl || DEFAULT_BRIDGE_URL).replace(/\/+$/, ""),
    bridgeToken: String(saved.bridgeToken || ""),
  };
}

async function saveSettings(settings) {
  const clean = {
    bridgeUrl: String(settings.bridgeUrl || DEFAULT_BRIDGE_URL).replace(/\/+$/, ""),
    bridgeToken: String(settings.bridgeToken || ""),
  };
  await chrome.storage.local.set({ [SETTINGS_KEY]: clean });
  return clean;
}

async function updateBadge() {
  try {
    const q = await ensureQueue();
    const pending = await q.size();
    await chrome.action.setBadgeText({ text: pending > 0 ? (pending > 99 ? "99+" : String(pending)) : "" });
    await chrome.action.setBadgeBackgroundColor({ color: "#7d2ae8" });
    await chrome.action.setTitle({
      title:
        pending > 0
          ? "Arena → Canva: " + pending + " حمولة بانتظار الإرسال"
          : "Arena → Canva Bridge",
    });
  } catch {
    /* الأيقونة تجميلية — لا تُفشل التدفق */
  }
}

async function ensureQueue() {
  if (queue) return queue;
  const storage = ArenaCanvaQueue.createChromeStorageAdapter(chrome.storage.local, QUEUE_KEY);
  queue = new ArenaCanvaQueue.RetryQueue(storage, {
    maxAttempts: 8,
    baseDelayMs: 2000,
    maxDelayMs: 120000,
    onDead: (item) => {
      console.warn("[ArenaCanva] حمولة استنفدت محاولاتها:", item.id, item.lastError);
    },
  });
  return queue;
}

/** مرسِل الحمولة الواحدة إلى الجسر — يُستخدم كـ handler لقائمة الانتظار. */
async function sendPayloadToBridge(payload) {
  const settings = await getSettings();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const headers = { "Content-Type": "application/json" };
    if (settings.bridgeToken) headers["x-bridge-token"] = settings.bridgeToken;
    const res = await fetch(settings.bridgeUrl + "/api/payloads", {
      method: "POST",
      headers: headers,
      body: JSON.stringify({ version: 1, payload: payload }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error("Bridge رد بـ " + res.status + (text ? ": " + text.slice(0, 200) : ""));
    }
    return res.json().catch(() => ({}));
  } finally {
    clearTimeout(timer);
  }
}

async function flushQueue() {
  const q = await ensureQueue();
  const summary = await q.processDue(async (payload) => {
    await sendPayloadToBridge(payload);
  });
  await updateBadge();
  return summary;
}

async function enqueueAndFlush(payload) {
  const q = await ensureQueue();
  const item = await q.enqueue(payload.id, payload);
  await updateBadge();
  let summary = { succeeded: 0, failed: 0, dead: 0 };
  try {
    summary = await flushQueue();
  } catch (err) {
    console.warn("[ArenaCanva] تعذّر الإرسال الفوري (سيُعاد لاحقاً):", err);
  }
  return { item: item, summary: summary, pending: await q.size() };
}

async function sendMessageToActiveTab(message) {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs && tabs[0];
  if (!tab || !tab.id) throw new Error("لا توجد تبويبات نشطة");
  return chrome.tabs.sendMessage(tab.id, message);
}

function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "arena-canva-selection",
      title: "إرسال النص المحدد إلى Canva (عبر الجسر)",
      contexts: ["selection"],
      documentUrlPatterns: ["https://arena.ai/*", "https://*.arena.ai/*"],
    });
    chrome.contextMenus.create({
      id: "arena-canva-page",
      title: "مسح صفحة Arena وإرسال المخرجات إلى Canva",
      contexts: ["page"],
      documentUrlPatterns: ["https://arena.ai/*", "https://*.arena.ai/*"],
    });
    chrome.contextMenus.create({
      id: "arena-canva-flush",
      title: "إعادة محاولة إرسال الحمولات المعلقة",
      contexts: ["action"],
    });
  });
}

chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => {});

chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus();
  chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
  flushQueue().catch(() => {});
  updateBadge().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
  flushQueue().catch(() => {});
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FLUSH_ALARM) flushQueue().catch(() => {});
});

chrome.contextMenus.onClicked.addListener(async (info) => {
  try {
    if (info.menuItemId === "arena-canva-selection") {
      await sendMessageToActiveTab({ type: "SEND_SELECTION" });
    } else if (info.menuItemId === "arena-canva-page") {
      await sendMessageToActiveTab({ type: "SCAN_AND_SEND" });
    } else if (info.menuItemId === "arena-canva-flush") {
      await flushQueue();
    }
  } catch (err) {
    console.warn("[ArenaCanva] خطأ قائمة السياق:", err);
  }
});

if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener(async (command) => {
    try {
      if (command === "send-selection-to-canva") {
        await sendMessageToActiveTab({ type: "SEND_SELECTION" });
      } else if (command === "scan-and-send-page") {
        await sendMessageToActiveTab({ type: "SCAN_AND_SEND" });
      }
    } catch (err) {
      console.warn("[ArenaCanva] خطأ الاختصار:", err);
    }
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      // Content scripts may enqueue payloads, but must never read settings or tokens.
      if (_sender.tab && message?.type !== "SEND_PAYLOAD") {
        sendResponse({ ok: false, error: "غير مصرح لهذا السياق" });
        return;
      }
      if (!message || typeof message.type !== "string") {
        sendResponse({ ok: false, error: "رسالة غير معروفة" });
        return;
      }
      switch (message.type) {
        case "SEND_PAYLOAD": {
          if (!message.payload || !message.payload.id) {
            sendResponse({ ok: false, error: "حمولة بلا id" });
            return;
          }
          const result = await enqueueAndFlush(message.payload);
          sendResponse({ ok: true, pending: result.pending, summary: result.summary });
          return;
        }
        case "FLUSH_QUEUE": {
          const summary = await flushQueue();
          const q = await ensureQueue();
          sendResponse({ ok: true, summary: summary, pending: await q.size() });
          return;
        }
        case "GET_STATUS": {
          const q = await ensureQueue();
          const settings = await getSettings();
          sendResponse({ ok: true, pending: await q.size(), bridgeUrl: settings.bridgeUrl });
          return;
        }
        case "GET_SETTINGS": {
          sendResponse({ ok: true, settings: await getSettings() });
          return;
        }
        case "SET_SETTINGS": {
          const settings = await saveSettings(message.settings || {});
          await flushQueue().catch(() => {});
          sendResponse({ ok: true, settings: settings });
          return;
        }
        default:
          sendResponse({ ok: false, error: "نوع رسالة غير معروف: " + message.type });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  })();
  return true; // إبقاء قناة الرد مفتوحة للـ async
});
