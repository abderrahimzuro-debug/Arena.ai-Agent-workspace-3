import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  MultilineInput,
  Pill,
  Rows,
  Text,
  TextInput,
  Title,
} from "@canva/app-ui-kit";
import {
  validateArenaPayload,
  type ArenaPayload,
  type QueuedPayload,
} from "@arena-canva/shared";
import {
  ackPayload,
  enqueuePayload,
  fetchBridgeHealth,
  fetchPendingPayloads,
  loadBridgeSettings,
  saveBridgeSettings,
  validateBridgeUrl,
  type BridgeSettings,
} from "./lib/bridge.js";
import {
  canRenderAsSvg,
  describeInsertPlan,
  insertPayload,
  payloadPreview,
  type InsertMode,
} from "./lib/insert.js";
import { SAMPLE_PAYLOADS } from "./lib/samples.js";

const KIND_LABELS: Record<string, string> = {
  text: "نص",
  richtext: "نص منسق",
  table: "جدول",
  image: "صورة",
  svg: "SVG",
  json: "JSON",
  code: "كود",
  mixed: "مختلط",
};

interface Notice {
  tone: "positive" | "critical" | "info";
  text: string;
}

export function App() {
  const [settings, setSettings] = useState<BridgeSettings>(() => loadBridgeSettings());
  const [connected, setConnected] = useState(false);
  const [healthText, setHealthText] = useState("لم يتم الاتصال بالجسر بعد.");
  const [payloads, setPayloads] = useState<QueuedPayload[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [manualJson, setManualJson] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const refresh = useCallback(async (current: BridgeSettings) => {
    setLoading(true);
    try {
      const health = await fetchBridgeHealth(current);
      setConnected(true);
      setHealthText(
        `الجسر متصل ✓ — Canva Connect: ${
          health.canvaConnected ? "متصل" : health.canvaConfigured ? "مهيأ (يحتاج OAuth من الجسر)" : "غير مهيأ"
        } — منتظر: ${health.payloads.pending}`,
      );
      const items = await fetchPendingPayloads(current);
      setPayloads(items);
    } catch (err) {
      setConnected(false);
      setHealthText(
        `تعذّر الاتصال بالجسر على ${current.url}. تحقّق من العنوان والرمز والخادم — (${err instanceof Error ? err.message : String(err)})`,
      );
      setPayloads([]);
    } finally {
      setLoading(false);
    }
  }, []);

  // اتصال أولي + تحديث دوري اختياري
  useEffect(() => {
    void refresh(settingsRef.current);
  }, [refresh]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => {
      void refresh(settingsRef.current);
    }, 8000);
    return () => clearInterval(timer);
  }, [autoRefresh, refresh]);

  const handleConnect = () => {
    let clean: BridgeSettings;
    try {
      clean = { ...settings, url: validateBridgeUrl(settings.url.trim()) };
    } catch (err) {
      setNotice({ tone: "critical", text: err instanceof Error ? err.message : String(err) });
      return;
    }
    setSettings(clean);
    saveBridgeSettings(clean);
    void refresh(clean);
  };

  const handleInsert = async (payload: ArenaPayload, mode: InsertMode, fromBridge: boolean) => {
    setBusyId(payload.id);
    setNotice(null);
    try {
      const plan = describeInsertPlan(payload, mode);
      const result = await insertPayload(payload, mode);
      if (fromBridge) {
        await ackPayload(settingsRef.current, payload.id, "inserted").catch(() => {
          /* التأكيد فشل شبكياً — لا نعيد الإدراج، الجسر سيحتفظ بالحالة القديمة */
        });
        setPayloads((prev) => prev.filter((p) => p.payload.id !== payload.id));
      }
      setNotice({
        tone: "positive",
        text: `تم الإدراج بنجاح (${result.steps.length} خطوة: ${plan.map((s) => s.element).join(" ← ") || result.mode}). حرّك/عدّل العنصر داخل التصميم بحرية.`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (fromBridge) {
        await ackPayload(settingsRef.current, payload.id, "failed", message).catch(() => {});
      }
      setNotice({
        tone: "critical",
        text: `فشل الإدراج: ${message}. إن كنت تختبر خارج محرر Canva فهذا متوقع — افتح التطبيق من داخل Canva للإدراج الفعلي.`,
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleArchive = async (payloadId: string) => {
    try {
      await ackPayload(settings, payloadId, "archived");
      setPayloads((prev) => prev.filter((p) => p.payload.id !== payloadId));
    } catch (err) {
      setNotice({ tone: "critical", text: `فشل الأرشفة: ${err instanceof Error ? err.message : String(err)}` });
    }
  };

  const parseManual = (): ArenaPayload | null => {
    try {
      const parsed = JSON.parse(manualJson) as { payload?: unknown } & Record<string, unknown>;
      const candidate = (parsed as { payload?: unknown }).payload ?? parsed;
      const result = validateArenaPayload(candidate);
      if (!result.ok) {
        setNotice({ tone: "critical", text: `JSON غير صالح: ${result.errors.join("؛ ")}` });
        return null;
      }
      return result.value;
    } catch (err) {
      setNotice({ tone: "critical", text: `تعذّر قراءة JSON: ${err instanceof Error ? err.message : String(err)}` });
      return null;
    }
  };

  const handleInsertManual = () => {
    const payload = parseManual();
    if (payload) void handleInsert(payload, "native", false);
  };

  const handleSendManualToBridge = async () => {
    const payload = parseManual();
    if (!payload) return;
    try {
      await enqueuePayload(settings, payload);
      setNotice({ tone: "positive", text: "أُرسلت الحمولة إلى الجسر وستظهر في القائمة أعلاه." });
      void refresh(settings);
    } catch (err) {
      setNotice({ tone: "critical", text: `فشل الإرسال إلى الجسر: ${err instanceof Error ? err.message : String(err)}` });
    }
  };

  const renderPayloadCard = (queued: QueuedPayload) => {
    const payload = queued.payload;
    const busy = busyId === payload.id;
    const showSvgOptions = canRenderAsSvg(payload);
    return (
      <Box key={payload.id} border="ui" borderRadius="standard" padding="2u">
        <Rows spacing="1u">
          <Title size="small">{payload.title || KIND_LABELS[payload.kind] || payload.kind}</Title>
          <Pill text={KIND_LABELS[payload.kind] ?? payload.kind} size="small" />
          <PayloadPreview payload={payload} />
          <Text size="small" tone="secondary">
            {`المحاولات: ${queued.attempts} · ${new Date(queued.enqueuedAt).toLocaleString()}`}
          </Text>
          <Button
            variant="primary"
            stretch
            loading={busy}
            disabled={busy}
            onClick={() => void handleInsert(payload, "native", true)}
          >
            إدراج في التصميم
          </Button>
          {showSvgOptions && (
            <Rows spacing="1u">
              <Button
                variant="secondary"
                stretch
                disabled={busy}
                onClick={() => void handleInsert(payload, "svg", true)}
              >
                إدراج كـ SVG
              </Button>
              <Button
                variant="secondary"
                stretch
                disabled={busy}
                onClick={() => void handleInsert(payload, "png", true)}
              >
                إدراج كـ PNG
              </Button>
            </Rows>
          )}
          <Button
            variant="tertiary"
            stretch
            disabled={busy}
            onClick={() => void handleArchive(payload.id)}
          >
            أرشفة دون إدراج
          </Button>
        </Rows>
      </Box>
    );
  };

  return (
    <div className="app-shell">
      <Rows spacing="2u">
        <Title size="medium">Arena → Canva</Title>
        <Text size="medium">
          استقبال مخرجات محادثات Arena (نصوص منسقة، جداول، صور، SVG، بيانات مهيكلة)
          وإدراجها في التصميم الحالي بضغطة زر.
        </Text>

        {notice && (
          <Alert tone={notice.tone} onDismiss={() => setNotice(null)}>
            {notice.text}
          </Alert>
        )}

        <Box border="ui" borderRadius="standard" padding="2u">
          <Rows spacing="1u">
            <Title size="small">اتصال الجسر المحلي (Bridge)</Title>
            <TextInput
              type="url"
              placeholder="http://localhost:8787"
              value={settings.url}
              onChange={(value) => setSettings((s) => ({ ...s, url: value }))}
            />
            <TextInput
              placeholder="رمز الجسر (اختياري)"
              value={settings.token}
              onChange={(value) => setSettings((s) => ({ ...s, token: value }))}
            />
            <Button variant="primary" stretch loading={loading} onClick={handleConnect}>
              حفظ والاتصال
            </Button>
            <Text size="small" tone={connected ? "primary" : "critical"}>
              {healthText}
            </Text>
            <Button
              variant="secondary"
              stretch
              loading={loading}
              onClick={() => void refresh(settings)}
            >
              تحديث قائمة الحمولات
            </Button>
            <Button
              variant="tertiary"
              stretch
              onClick={() => setAutoRefresh((v) => !v)}
            >
              {autoRefresh ? "التحديث التلقائي: يعمل (كل 8 ثوانٍ)" : "التحديث التلقائي: متوقف"}
            </Button>
          </Rows>
        </Box>

        <Title size="small">
          {payloads.length > 0
            ? `حمولات بانتظار الإدراج (${payloads.length})`
            : "حمولات بانتظار الإدراج"}
        </Title>
        {payloads.length === 0 ? (
          <Text size="medium" tone="secondary">
            لا حمولات منتظرة حالياً. التقط محتوى من Arena بإضافة Chrome (ستظهر لوحة
            «Arena → Canva» في صفحة المحادثة)، أو ألصق JSON بالأسفل، أو جرّب
            الحمولات التجريبية.
          </Text>
        ) : (
          <Rows spacing="2u">{payloads.map(renderPayloadCard)}</Rows>
        )}

        <Box border="ui" borderRadius="standard" padding="2u">
          <Rows spacing="1u">
            <Title size="small">لصق حمولة JSON يدوياً</Title>
            <Text size="small" tone="secondary">
              الصق ArenaPayload (أو الغلاف {"{ version: 1, payload }"})
              ثم أدرجه مباشرة أو أرسله إلى الجسر.
            </Text>
            <MultilineInput
              placeholder='{"kind":"table","title":"...","table":{"headers":[...],"rows":[[...]]}}'
              value={manualJson}
              onChange={(value) => setManualJson(value)}
              minRows={4}
            />
            <Button variant="primary" stretch onClick={handleInsertManual}>
              إدراج JSON في التصميم
            </Button>
            <Button variant="secondary" stretch onClick={() => void handleSendManualToBridge()}>
              إرسال JSON إلى الجسر
            </Button>
          </Rows>
        </Box>

        <Box border="ui" borderRadius="standard" padding="2u">
          <Rows spacing="1u">
            <Title size="small">حمولات تجريبية</Title>
            <Text size="small" tone="secondary">
              للتحقق السريع من الإدراج داخل Canva دون إضافة Chrome.
            </Text>
            {SAMPLE_PAYLOADS.map((sample) => (
              <Rows key={sample.id} spacing="1u">
                <Button
                  variant="secondary"
                  stretch
                  disabled={busyId === sample.id}
                  loading={busyId === sample.id}
                  onClick={() => void handleInsert(sample, "native", false)}
                >
                  {`إدراج: ${sample.title}`}
                </Button>
              </Rows>
            ))}
          </Rows>
        </Box>

        <Text size="small" tone="tertiary">
          تلميح: «إدراج كـ SVG/PNG» يحوّل الجداول والنصوص المعقدة إلى صورة واحدة
          عند الحاجة، بينما الإدراج العادي يبقي العناصر قابلة للتحرير داخل Canva.
        </Text>
      </Rows>
    </div>
  );
}

function PayloadPreview({ payload }: { payload: ArenaPayload }) {
  if (payload.table) {
    const rows = payload.table.rows.slice(0, 4);
    return (
      <div className="payload-table-wrap">
        <table className="payload-table">
          <thead>
            <tr>
              {payload.table.headers.map((h, i) => (
                <th key={i}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {payload.table.rows.length > 4 && (
          <Text size="small" tone="secondary">
            {`… و${payload.table.rows.length - 4} صف إضافي`}
          </Text>
        )}
      </div>
    );
  }
  if (payload.kind === "image" && (payload.imageUrl || payload.imageDataUrl)) {
    return (
      <img
        className="payload-image"
        src={payload.imageDataUrl || payload.imageUrl}
        alt={payload.imageAlt || payload.title}
      />
    );
  }
  if (payload.kind === "svg" && payload.svg) {
    const src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(payload.svg)))}`;
    return <img className="payload-image" src={src} alt={payload.title} />;
  }
  return (
    <Text size="small" tone="secondary">
      {payloadPreview(payload)}
    </Text>
  );
}
