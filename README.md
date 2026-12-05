# Arena ↔ Canva Bridge

ربط عملي ومرن بين منصة **Arena.ai** و**Canva** لنقل مخرجات المحادثات —
نصوص منسقة، جداول، صور، أكواد SVG، وبيانات مهيكلة (JSON) — وإدراجها
مباشرة داخل تصاميم Canva، عبر أربع طبقات تعمل معاً:

| المجلد | ماذا يفعل | التقنية |
|---|---|---|
| `shared/` | الأنواع الموحدة + التحقق + تحويل SVG + قائمة إعادة محاولة دائمة | TypeScript |
| `mcp-server/` | خادم MCP + جسر HTTP/WebSocket محلي يتصل بـ Canva Connect API (OAuth 2.0 + PKCE، تجديد تلقائي للرموز، رفع أصول، بحث تصاميم، تصدير) | TypeScript / Express / MCP SDK |
| `chrome-extension/` | إضافة متصفح (Manifest V3) تلتقط مخرجات `arena.ai` وترسلها للجسر مع قائمة انتظار دائمة في `chrome.storage` | Vanilla JS |
| `canva-app/` | تطبيق مصغر داخل محرر Canva يستقبل الحمولات ويدرجها في التصميم بضغطة زر (عناصر أصلية قابلة للتحرير، أو تحويل إلى SVG/PNG) | Canva Apps SDK + React + TypeScript |

## المعمارية

```
                        ┌─────────────────────────────────────────────────┐
                        │                    جهازك                         │
                        │                                                   │
  arena.ai (محادثة)     │   ┌──────────────┐   POST /api/payloads          │
  ─────────────────►    │   │ Chrome Ext.  │ ──────────────────────┐       │
  نصوص/جداول/صور/SVG    │   │ (MV3)        │   (+Retry Queue دائمة) │       │
                        │   └──────────────┘                         ▼       │
                        │                                   ┌──────────────┐ │
                        │   أداة MCP / عميل ذكاء اصطناعي     │  MCP Bridge  │ │
                        │   ───────── stdio ──────────────► │  :8787       │ │
                        │                                   │  HTTP + WS   │ │
                        │   ┌──────────────┐  GET pending    │  + OAuth     │ │
                        │   │  Canva App   │ ◄────────────── │  + Queue     │ │
                        │   │  (داخل Canva)│  ack بعد الإدراج └──────┬───────┘ │
                        │   └──────────────┘                         │       │
                        └─────────────────────────────────────────┼─────────┘
                                                     OAuth 2.0 + REST ▼
                                              ┌──────────────────────────────┐
                                              │   Canva Connect API          │
                                              │   assets / designs / exports │
                                              └──────────────────────────────┘
```

**تدفق البيانات الموحد:** كل شيء يتحول إلى `ArenaPayload` واحدة
(`shared/src/types.ts`): `{ id, kind, title, text?, richText?, table?,
imageUrl?, svg?, json?, code?, ... }` حيث `kind` واحد من
`text | richtext | table | image | svg | json | code | mixed`.
الإضافة تنتجها، الجسر يخزّنها ويتحقق منها، تطبيق Canva يدرجها،
وأدوات MCP تقرأها وترفعها كأصول Canva.

## المتطلبات

- **Node.js ≥ 20** وnpm
- حساب **Canva** (لإنشاء تطبيق مطوّر + Integration للـ Connect API)
- متصفح Chrome أو Chromium (لإضافة Chrome)
- اختياري: عميل MCP (مثل Claude Desktop) لاستخدام أدوات الخادم

## 1) إعداد تطبيق Canva للمطورين

### أ) إنشاء تطبيق Canva (الواجهة المصغرة)

1. ادخل [canva.com/developers/apps](https://www.canva.com/developers/apps)
   وسجّل الدخول بحساب Canva، ثم **Create an app**.
2. أعطِ التطبيق اسماً (مثل `Arena → Canva`) واختر نوعه تطبيقاً للتصميم.
3. في إعدادات التطبيق حدّد **App preview URL** إلى عنوان خادم التطوير
   المحلي لهذا المشروع: `http://localhost:8080`
   (وهو المنفذ الافتراضي في `canva-app/canva-app.config.ts`).
4. انسخ **App ID** الذي يعرضه لك التطبيق. فعّل من **Inside Canva → Permissions**
   الإذنين `canva:design:content:write` و`canva:asset:private:write`
   لإدراج العناصر ورفع الصور. قد تحتاج أيضاً ضبط المجالات المسموحة
   لشبكة التطبيق عند استخدام جسر HTTPS خارجي.

### ب) إنشاء Integration للـ Canva Connect API (لخادم MCP)

هذه منفصلة عن تطبيق الواجهة أعلاه: الـ Connect API هي REST API
للأصول والتصاميم والتصدير، وتُدار من صفحة الـ Integrations:

1. افتح [canva.com/developers/integrations](https://www.canva.com/developers/integrations)
   وأنشئ **Integration** جديدة.
2. انسخ **Client ID** و**Client Secret** — ستضعهما في `.env`
   (`CANVA_CLIENT_ID` / `CANVA_CLIENT_SECRET`). لا تشاركهما أبداً.
3. سجّل **Redirect URI** بالضبط كما في `.env`:
   `http://localhost:8787/oauth/canva/callback`
4. فعّل النطاقات (Scopes) التالية:
   `asset:read`, `asset:write`, `design:content:read`,
   `design:content:write`, `design:meta:read`
   (نفس القيمة الافتراضية في `.env.example`).
5. شغّل الجسر (الخطوة 2 بالأسفل) ثم افتح
   `http://localhost:8787/oauth/canva/start` في المتصفح، وافق على
   الأذونات — سيعيد Canva توجيهك للجسر الذي يحفظ الرموز محلياً
   (`data/tokens.json` بصلاحيات 0600) ويجدّدها تلقائياً قبل انتهائها.

### ج) أداة Canva CLI (اختياري، للتطوير والنشر الرسمي)

```bash
npm install -g @canva/cli     # أو استخدم npx @canva/cli
cd canva-app
canva apps start               # يربط خادم التطوير بحسابك ويفتح المعاينة
canva apps build               # بناء الإنتاج إلى canva-app/dist/
```

> هذا المشروع يبني تطبيق Canva بأداة Canva الرسمية
> `@canva/app-scripts` (`canva-app-scripts dev/build`)، وهي نفسها
> التي يستخدمها Canva CLI تحت الغطاء. يمكنك استعمال أيٍّ منهما.

## 2) التشغيل المحلي

```bash
# 1) التثبيت (npm workspaces: shared + mcp-server + canva-app + chrome-extension)
npm install

# 2) متغيرات البيئة
cp .env.example .env
#    ثم حرّر .env: املأ CANVA_CLIENT_ID و CANVA_CLIENT_SECRET من الخطوة 1-ب

# 3) بناء المكتبة المشتركة (تُبنى تلقائياً في أوامر dev أدناه عند الحاجة)
npm run build:shared

# 4) تشغيل الجسر + خادم MCP (المنفذ 8787) — في طرفية
npm run dev:bridge
#    الصحة:  http://localhost:8787/health
#    OAuth:  http://localhost:8787/oauth/canva/start

# 5) تشغيل تطبيق Canva (المنفذ 8080) — في طرفية ثانية
npm run dev:canva-app
#    ثم ضع http://localhost:8080 كـ App preview URL في تطبيقك (خطوة 1-أ)
#    وافتح التطبيق من داخل محرر Canva

# 6) تثبيت إضافة Chrome
#    افتح chrome://extensions ← فعّل وضع المطور ← «تحميل غير مضغوط»
#    واختر مجلد chrome-extension/ في هذا المستودع
```

### سير العمل الكامل

1. افتح محادثة على [arena.ai](https://arena.ai) — ستظهر لوحة
   **«Arena → Canva»** العائمة أسفل اليمين.
2. اضغط **«مسح الصفحة»** لالتقاط الجداول/الصور/الرسوم/النصوص،
   ثم **«إرسال الكل»** (أو حدّد نصاً واختر «إرسال النص المحدد»
   من قائمة الزر الأيمن، أو `Alt+Shift+C`).
3. إن كان الجسر متوقفاً وقت الإرسال، تُحفظ الحمولات في قائمة
   الإضافة الدائمة وتُرسل تلقائياً عند عودته.
4. افتح تطبيق **Arena → Canva** داخل محرر Canva — ستظهر الحمولات
   في القائمة (تحديث تلقائي كل 8 ثوانٍ عبر HTTP).
5. اضغط **«إدراج في التصميم»** لعناصر Canva أصلية قابلة للتحرير،
   أو **«إدراج كـ SVG» / «إدراج كـ PNG»** للمخرجات المعقدة.

### تشغيل خادم MCP فقط (لعميل ذكاء اصطناعي)

```bash
npm run build:shared && npm run build:mcp
node mcp-server/dist/index.js --stdio     # أو npm run dev:mcp
```

مثال إعداد لعميل MCP (مثل Claude Desktop — عدّل المسار المطلق):

```json
{
  "mcpServers": {
    "arena-canva": {
      "command": "node",
      "args": ["/absolute/path/to/repo/mcp-server/dist/index.js", "--stdio"],
      "env": {
        "CANVA_CLIENT_ID": "...",
        "CANVA_CLIENT_SECRET": "...",
        "CANVA_REDIRECT_URI": "http://localhost:8787/oauth/canva/callback"
      }
    }
  }
}
```

> ملاحظة: `npm run dev:bridge` يشغّل HTTP فقط، و`--stdio` يشغّل MCP فقط.
> لدمج MCP والجسر في **العملية نفسها**، اضبط عميل MCP لتشغيل
> `node mcp-server/dist/index.js --both` ولا تشغّل جسراً آخر على المنفذ نفسه.
> العمليات المنفصلة لا تتزامن حمولاتها تلقائياً في الذاكرة، ولا ينبغي أن
> تكتب إلى ملف الحمولات نفسه بالتزامن.

## 3) أدوات MCP المتوفرة (15 أداة)

| الأداة | الوصف |
|---|---|
| `canva_health` | حالة الاتصال بالجسر وCanva وعدد الحمولات المنتظرة |
| `canva_get_auth_url` | بناء رابط OAuth (PKCE S256) + إرجاع الـ verifier |
| `canva_exchange_code` | استبدال code بالرموز وحفظها (تجديد تلقائي لاحق) |
| `canva_search_designs` | بحث في تصاميم المستخدم (Connect API) |
| `canva_get_design` | بيانات تصميم واحد |
| `canva_create_design` | إنشاء تصميم من preset أو بأبعاد مخصصة |
| `canva_upload_asset_from_url` | رفع أصل من رابط HTTPS عام |
| `canva_get_asset` | بيانات أصل مرفوع |
| `canva_upload_payload` | تحويل حمولة Arena (نص/جدول/SVG/صورة/JSON) ورفعها كأصل Canva |
| `canva_export_design` | تصدير تصميم PNG/JPG/PDF/SVG/GIF/MP4 (مع انتظار اختياري) |
| `canva_get_export` | حالة مهمة تصدير وروابط التنزيل |
| `arena_list_pending_payloads` | حمولات الجسر (الملتقطة من إضافة Chrome) |
| `arena_enqueue_payload` | إضافة حمولة جديدة إلى قائمة الجسر |
| `arena_ack_payload` | تأكيد إدراج/فشل/أرشفة حمولة |
| `arena_payload_to_svg` | تحويل أي حمولة إلى SVG محلياً دون اتصال |

## 4) واجهة الجسر HTTP (Bridge API)

المنفذ الافتراضي `8787` — نفس الواجهة لإضافة Chrome وتطبيق Canva:

| المسار | الطريقة | الوصف |
|---|---|---|
| `/health` | GET | حالة الجسر واتصال Canva وعدد الحمولات |
| `/api/payloads?status=pending` | GET | قائمة الحمولات (فلترة بالحالة) |
| `/api/payloads` | POST | إضافة حمولة — الجسم: `{version:1, payload}` أو الحمولة مباشرة |
| `/api/payloads/bulk` | POST | إرسال دفعات `{payloads:[...]}` |
| `/api/payloads/:id` | GET | حمولة واحدة |
| `/api/payloads/:id/ack` | POST | تأكيد: `{status:"inserted\|failed\|archived", error?}` |
| `/api/payloads/:id/render.svg` | GET | تحويل الحمولة إلى SVG فوراً |
| `/api/canva/designs?query=` | GET | وكيل بحث تصاميم Canva (يحتاج رموز) |
| `/api/canva/assets/from-payload/:id` | POST | رفع حمولة محفوظة كأصل Canva |
| `/oauth/canva/start` | GET | بدء OAuth (PKCE) من المتصفح |
| `/oauth/canva/callback` | GET | استقبال Canva وحفظ الرموز |
| `/oauth/canva/status` | GET | حالة الاتصال |
| `/ws` | WS | بث فوري: `payload:new` / `payload:ack` / `canva:connected` |

عند تعيين `BRIDGE_TOKEN` في `.env` يجب إرسال ترويسة
`x-bridge-token` مع كل طلب (عدا `/health` وcallback).

### أمثلة حمولات

```jsonc
// جدول
{ "kind": "table", "title": "مبيعات الربع",
  "table": { "headers": ["الشهر", "القيمة"],
             "rows": [["يناير", "100"], ["فبراير", "250"]] } }

// نص منسق
{ "kind": "richtext",
  "richText": [ { "type": "heading", "level": 1, "text": "عنوان" },
                { "type": "list-item", "text": "عنصر قائمة" } ],
  "text": "عنوان\n\nعنصر قائمة" }

// صورة / SVG / JSON / كود
{ "kind": "image", "imageUrl": "https://example.com/a.png", "imageAlt": "وصف" }
{ "kind": "svg", "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" ...>...</svg>" }
{ "kind": "json", "json": { "المنتج": "حقيبة", "السعر": 4500 } }
{ "kind": "code", "code": { "language": "typescript", "code": "const x = 1;" } }
```

## 5) النشر والرفع

- **الجسر (mcp-server):** التنفيذ الحالي مخصص للاستخدام المحلي ولم يُجهّز
  لنشر متعدد المستخدمين. للنشر العام يلزم تطوير عزل الحسابات والمصادقة
  وتخزين آمن ومراجعة أمنية أولاً، ثم وضعه خلف HTTPS. حدّث عنوان OAuth
  المسجل في Canva وحقل Bridge URL في التطبيق والإضافة عند النشر؛ قد تمنع
  سياسات المتصفح أو Canva اتصال صفحة HTTPS بعنوان HTTP محلي.
- **تطبيق Canva:** `npm run build -w @arena-canva/canva-app` ينتج
  `canva-app/dist/app.js`؛ ارفع ناتج البناء من صفحة تطبيقك في
  بوابة مطوري Canva (أو عبر `canva apps build` ثم النشر من البوابة)
  ومرّ عبر مراجعة Canva قبل النشر العام.
- **إضافة Chrome:** من مجلد `chrome-extension/` اضغط
  «تحميل غير مضغوط» محلياً، أو حزّم المجلد ZIP وانشره في
  Chrome Web Store (حدّث `host_permissions` لتشمل رابط الجسر العام
  عند النشر).

## 6) الأمان

- `.env` و`data/tokens.json` و`data/payloads.json` **مستثناة من Git**
  (راجع `.gitignore`) — لا ترفع أسراراً أبداً.
- الرموز تُحفظ بصلاحيات ملف `0600` وتُجدَّد تلقائياً قبل انتهائها
  بهامش 60 ثانية، مع دمج طلبات التجديد المتزامنة.
- الجسر يستمع افتراضياً على `127.0.0.1` فقط. الرمز اختياري وليس
  بديلاً عن مصادقة كاملة وعزل المستخدمين. مع تفعيله يمكن بدء OAuth
  محلياً من `/oauth/canva/start?token=...`؛ تجنّب تسجيل روابط الرموز.
  يحتاج WebSocket أيضاً الرمز عبر الترويسة أو `?token=`، وتجنّب
  تسجيل عناوين URL عند استعمال الخيار الأخير.
- SVG القادم من الصفحات يُعقَّم (`sanitizeSvg`) قبل الرفع:
  إزالة `<script>` و`foreignObject` وسمات `on*` وروابط `javascript:`.
- إضافة Chrome تعمل على نطاقات `arena.ai` فقط ولا تتصل بأي خادم خارجي.

## 7) الاختبارات والتحقق

```bash
npm test          # shared + mcp-server + chrome-extension + canva-app
npm run typecheck # فحص أنواع mcp-server وتطبيق Canva
npm run build     # بناء الكل (shared ← mcp-server ← canva-app)
```

تغطية الاختبارات: تحقق الحمولات وتطبيع الجداول، قائمة إعادة المحاولة
(تراجع أسي/موت بعد الاستنفاد/منع التكرار)، تحويل وتعقيم SVG،
PKCE وتبادل/تجديد الرموز، مخزن الرموز (تجديد واحد تحت التزامن)،
عميل Canva (401←تجديد←نجاح، رفع ثنائي، تصدير واستطلاع)،
واجهة الجسر HTTP كاملة، استخراج إضافة Chrome، وخطة إدراج Canva.

## 8) استكشاف الأخطاء

| المشكلة | السبب المحتمل والحل |
|---|---|
| «تعذّر الاتصال بالجسر» في الإضافة/التطبيق | الجسر غير شغال: شغّل `npm run dev:bridge` وتحقق من `/health` |
| أدوات Canva تعيد «غير مهيأ» | `.env` بلا Client ID/Secret: املأهما من Integration ثم أعد التشغيل |
| «غير متصل بـ Canva بعد» | لم تتم OAuth: افتح `http://localhost:8787/oauth/canva/start` مرة واحدة |
| فشل OAuth بـ redirect_uri mismatch | قيمة `CANVA_REDIRECT_URI` يجب أن تطابق المسجّلة في بوابة Canva حرفياً |
| الإدراج يفشل داخل تطبيق Canva | افتح التطبيق من داخل محرر Canva (الأزرار لا تعمل في متصفح عادي) — وراجع رسالة الخطأ في الواجهة |
| صور `localhost` تُرفض عند الرفع | Canva يتطلب HTTPS عاماً أو data URL: التقط الصورة من رابطها الأصلي، أو ارفعها عبر `canva_upload_payload`/الجسر |
| حمولات الإضافة لا تصل | الجسر متوقف وقت الالتقاط؟ لا مشكلة — تُحفظ في الإضافة وتُرسل تلقائياً (Alarm كل دقيقة) أو زر «إعادة المحاولة الآن» من أيقونة الإضافة |
| المنفذ 8787/8080 مشغول | غيّر `BRIDGE_PORT` (و`CANVA_REDIRECT_URI` تبعاً لذلك) أو منفذ `devServer` في `canva-app/canva-app.config.ts` |

## 9) هيكل المشروع

```
.
├── shared/                  # @arena-canva/shared
│   └── src/                 # types.ts, validation.ts, retry-queue.ts, svg.ts
├── mcp-server/              # @arena-canva/mcp-server
│   └── src/
│       ├── index.ts         # الدخول الموحد: --stdio / --http / --both
│       ├── config.ts        # متغيرات البيئة
│       ├── canva/           # auth.ts (OAuth+PKCE) • token-store.ts • client.ts
│       ├── bridge/server.ts # HTTP/WS + OAuth routes + Payload API
│       ├── mcp/server.ts    # أدوات MCP الخمس عشرة
│       └── payload-store.ts # قائمة حمولات الجسر
├── chrome-extension/        # إضافة MV3 (بلا خطوة بناء)
│   ├── manifest.json
│   ├── background.js        # Service Worker + Retry Queue دائمة
│   ├── lib/                 # queue.js • extract.js (استخراج DOM)
│   ├── content/             # اللوحة العائمة في arena.ai
│   └── popup/               # إعدادات وحالة الجسر
├── canva-app/               # تطبيق Canva (Apps SDK)
│   ├── canva-app.config.ts  # @canva/app-scripts (Rsbuild, منفذ 8080)
│   └── src/
│       ├── index.tsx / app.tsx
│       └── lib/             # bridge.ts • insert.ts • plan.ts • png.ts • samples.ts
├── .env.example             # كل المتغيرات موثقة
└── README.md                # هذا الملف
```

## قيود معروفة

- رفع الأصول من رابط يستخدم واجهة Canva التجريبية `url-asset-uploads`،
  والتي قد تتغير ولا تناسب النشر العام دون مراجعة متطلبات Canva.
- لم يُختبر سير العمل من البداية للنهاية بحساب Canva أو على واجهة Arena حقيقية؛
  يتطلب التحقق النهائي تسجيل التطبيق وإجراء OAuth وتجربة الإضافة داخل المتصفح.
- تحويل PNG يتم في متصفح تطبيق Canva (Canvas) لأن بيئة Node لا تملك
  مرسّماً افتراضياً — الجسر يحوّل إلى SVG، والتطبيق يرسم PNG عند الطلب.
- رفع الصور في تطبيق Canva عبر Apps SDK يقبل HTTPS عاماً أو
  data URL حتى 10MB؛ الصور الأكبر تُرفع عبر Connect API في الجسر/أدوات MCP.
- استخراج إضافة Chrome يعتمد على عناصر دلالية عامة
  (`table/img/svg/pre` وحاويات الرسائل) لا على بنية DOM محددة لـ arena.ai،
  لذا يصمد أمام تغييرات الواجهة لكن قد يفوّت محتوى داخل عناصر غير دلالية.
- SVG المعقّم دفاعي (regex) وليس محلل XML كامل — لا تمرّر SVG من مصادر
  غير موثوقة دون مراجعة إضافية عند النشر العام.
