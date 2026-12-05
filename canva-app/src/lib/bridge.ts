import type { ArenaPayload, PayloadStatus, QueuedPayload } from "@arena-canva/shared";

/**
 * عميل الجسر المحلي (Bridge) من داخل تطبيق Canva.
 * نفس واجهة HTTP التي تستخدمها إضافة Chrome، لكن من متصفح المستخدم.
 */
export interface BridgeSettings {
  url: string;
  token: string;
}

const STORAGE_KEY = "arenaCanvaBridgeSettings";

function envDefault(): string {
  // The public URL is entered by the user in the app; secrets are never bundled.
  return "http://localhost:8787";
}

export function loadBridgeSettings(): BridgeSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<BridgeSettings>;
      return {
        url: String(parsed.url || envDefault()).replace(/\/+$/, ""),
        token: String(parsed.token || ""),
      };
    }
  } catch {
    /* تجاهل — قيم افتراضية */
  }
  return { url: envDefault().replace(/\/+$/, ""), token: "" };
}

export function saveBridgeSettings(settings: BridgeSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...settings, url: settings.url.replace(/\/+$/, "") }));
  } catch {
    /* التخزين المحلي غير متاح — تبقى الإعدادات للجلسة الحالية */
  }
}

export function validateBridgeUrl(value: string): string {
  const url = new URL(value);
  const local = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if ((url.protocol !== "https:" && !local) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("استخدم عنوان HTTPS أصلياً للجسر أو HTTP محلياً للتطوير");
  }
  return url.origin;
}

function headers(settings: BridgeSettings): Record<string, string> {
  validateBridgeUrl(settings.url);
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (settings.token) h["x-bridge-token"] = settings.token;
  return h;
}

export interface BridgeHealth {
  ok: boolean;
  canvaConfigured: boolean;
  canvaConnected: boolean;
  payloads: Record<PayloadStatus, number>;
}

export async function fetchBridgeHealth(settings: BridgeSettings): Promise<BridgeHealth> {
  const res = await fetch(`${settings.url}/health`, { headers: headers(settings) });
  if (!res.ok) throw new Error(`الجسر رد بـ HTTP ${res.status}`);
  return (await res.json()) as BridgeHealth;
}

export async function fetchPendingPayloads(settings: BridgeSettings, limit = 100): Promise<QueuedPayload[]> {
  const res = await fetch(`${settings.url}/api/payloads?status=pending&limit=${limit}`, {
    headers: headers(settings),
  });
  if (!res.ok) throw new Error(`فشل جلب الحمولات (HTTP ${res.status})`);
  const body = (await res.json()) as { items: QueuedPayload[] };
  return body.items ?? [];
}

export async function ackPayload(
  settings: BridgeSettings,
  payloadId: string,
  status: Exclude<PayloadStatus, "pending">,
  error?: string,
): Promise<void> {
  const res = await fetch(`${settings.url}/api/payloads/${encodeURIComponent(payloadId)}/ack`, {
    method: "POST",
    headers: headers(settings),
    body: JSON.stringify({ status, ...(error ? { error } : {}) }),
  });
  if (!res.ok) throw new Error(`فشل تأكيد الحمولة (HTTP ${res.status})`);
}

export async function enqueuePayload(settings: BridgeSettings, payload: ArenaPayload): Promise<QueuedPayload> {
  const res = await fetch(`${settings.url}/api/payloads`, {
    method: "POST",
    headers: headers(settings),
    body: JSON.stringify({ version: 1, payload }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { errors?: string[]; error?: string };
    throw new Error(body.errors?.join("؛ ") || body.error || `HTTP ${res.status}`);
  }
  const body = (await res.json()) as { item: QueuedPayload };
  return body.item;
}
