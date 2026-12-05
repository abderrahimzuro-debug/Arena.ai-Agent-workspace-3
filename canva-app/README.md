# تطبيق Canva — Arena → Canva

تطبيق مصغر داخل محرر Canva مبني بـ **Canva Apps SDK** (`@canva/design`،
`@canva/asset`، `@canva/app-ui-kit`) مع React + TypeScript، ويُبنى بأداة
Canva الرسمية `@canva/app-scripts` (Rsbuild).

يستقبل الحمولات التي جمعتها إضافة Chrome من محادثات Arena عبر الجسر
المحلي (`mcp-server`) ويدرجها في التصميم الحالي بضغطة زر.

## استراتيجيات الإدراج

| النوع | الإدراج العادي (native) | كـ SVG | كـ PNG |
|---|---|---|---|
| نص منسق | عنصر richtext بعناوين وقوائم حقيقية | SVG صورة | PNG عبر Canvas |
| جدول | عنصر جدول Canva أصلي | شبكة SVG | PNG |
| صورة | رفع `@canva/asset` ثم إدراج | (الصورة الأصلية) | (الصورة الأصلية) |
| SVG | رفع كصورة SVG وإدراج | كما هو | رسم PNG في المتصفح |
| JSON/كود | نص منسق منسق | SVG نصي | PNG نصي |

## التشغيل

```bash
# من جذر المستودع (يبني shared أولاً تلقائياً عبر npm workspaces عند الحاجة)
npm install
npm run build:shared
npm run dev:canva-app        # أو: cd canva-app && npm run dev
```

ثم في بوابة مطوري Canva (رابط التطبيق الخاص بك) ضع
`http://localhost:8080` كـ **App preview URL**، وافتح التطبيق من داخل
محرر Canva عبر رابط المعاينة. راجع قسم «إعداد تطبيق Canva للمطورين»
في `README.md` الجذري للخطوات الكاملة.

## التحقق

```bash
npm run typecheck -w @arena-canva/canva-app
npm test -w @arena-canva/canva-app     # typecheck + اختبارات خطة الإدراج
npm run build -w @arena-canva/canva-app
```

## ملاحظات

- رفع الصور عبر Apps SDK يتطلب رابط HTTPS عاماً أو data URL (≤ 10MB) —
  الصور المحلية `localhost` تُرفض من Canva؛ لهذا تمر الصور عادةً عبر
  إضافة Chrome برابطها الأصلي أو عبر Connect API في الجسر.
- عند الفتح خارج محرر Canva (متصفح عادي) ستعمل المعاينة والقوائم،
  لكن أزرار الإدراج ستفشل برسالة واضحة — هذا سلوك متوقع من SDK.
