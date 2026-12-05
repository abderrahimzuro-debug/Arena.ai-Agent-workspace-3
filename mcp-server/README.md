# MCP Server + Bridge — Arena ↔ Canva

خادم MCP (TypeScript) يتصل بـ **Canva Connect API** عبر OAuth 2.0
(+PKCE) مع تجديد تلقائي للرموز، ويشغّل بالتوازي جسراً محلياً
HTTP/WebSocket على المنفذ `8787` تتواصل عبره إضافة Chrome وتطبيق Canva.

## التشغيل

```bash
# من جذر المستودع: npm install ثم cp .env.example .env واملأ بيانات Canva
npm run build:shared
npm run dev -w @arena-canva/mcp-server        # جسر HTTP فقط (--http)
node mcp-server/dist/index.js --stdio         # MCP عبر stdio فقط (لعميل MCP)
node mcp-server/dist/index.js --both          # الاثنان (الافتراضي)
```

أول مرة: افتح `http://localhost:8787/oauth/canva/start` في المتصفح
لإتمام OAuth وحفظ الرموز في `data/tokens.json` (تُجدَّد تلقائياً).

## المحتويات

- `src/canva/auth.ts` — PKCE S256، بناء رابط التفويض، تبادل code، تجديد token
- `src/canva/token-store.ts` — حفظ 0600 + تجديد single-flight قبل الانتهاء بـ 60 ثانية
- `src/canva/client.ts` — REST: تصاميم (بحث/جلب/إنشاء)، أصول (من URL أو رفع ثنائي octet-stream + استطلاع)، تصدير (إنشاء + انتظار)؛ 401←تجديد وإعادة، 429/5xx←تراجع أسي
- `src/bridge/server.ts` — Payload API + OAuth routes + WS `/ws`
- `src/mcp/server.ts` — 15 أداة MCP (`canva_*` و`arena_*`)
- `src/payload-store.ts` — قائمة حمولات الجسر (ذاكرة + JSON اختياري)

التفاصيل الكاملة (أدوات MCP، واجهة HTTP، الإعداد في بوابة Canva):
راجع `README.md` في جذر المستودع.

## الاختبارات

```bash
npm test -w @arena-canva/mcp-server
```
