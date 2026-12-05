import type { ArenaPayload } from "@arena-canva/shared";

/** حمولات تجريبية للاختبار داخل Canva دون الحاجة لإضافة Chrome. */
export const SAMPLE_PAYLOADS: ArenaPayload[] = [
  {
    id: "pl_sample_richtext",
    kind: "richtext",
    title: "نص منسق تجريبي من Arena",
    createdAt: new Date().toISOString(),
    source: "manual",
    text: "عنوان رئيسي\n\nفقرة نصية عادية من محادثة Arena.\n\n- نقطة أولى\n- نقطة ثانية",
    richText: [
      { type: "heading", level: 1, text: "عنوان رئيسي من Arena" },
      { type: "paragraph", text: "هذه فقرة نصية عادية وصلت من محادثة Arena وستُدرج كنص منسق قابل للتحرير في Canva." },
      { type: "list-item", text: "عنصر قائمة أول" },
      { type: "list-item", text: "عنصر قائمة ثانٍ" },
      { type: "quote", text: "اقتباس تجريبي يوضح تنسيق الاقتباس." },
    ],
  },
  {
    id: "pl_sample_table",
    kind: "table",
    title: "مبيعات الربع الأول",
    createdAt: new Date().toISOString(),
    source: "manual",
    table: {
      caption: "مبيعات الربع الأول",
      headers: ["الشهر", "المبيعات", "النمو"],
      rows: [
        ["يناير", "120,000 دج", "+8%"],
        ["فبراير", "135,500 دج", "+13%"],
        ["مارس", "148,200 دج", "+9%"],
      ],
    },
  },
  {
    id: "pl_sample_svg",
    kind: "svg",
    title: "رسم SVG تجريبي",
    createdAt: new Date().toISOString(),
    source: "manual",
    svg: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><rect width="640" height="360" rx="24" fill="#7d2ae8"/><text x="320" y="170" text-anchor="middle" font-family="Arial" font-size="42" font-weight="700" fill="#ffffff">Arena → Canva</text><text x="320" y="220" text-anchor="middle" font-family="Arial" font-size="22" fill="#ffffff">SVG قادم من محادثة ذكاء اصطناعي</text></svg>',
  },
  {
    id: "pl_sample_image",
    kind: "image",
    title: "صورة تجريبية (picsum)",
    createdAt: new Date().toISOString(),
    source: "manual",
    imageUrl: "https://picsum.photos/seed/arena/800/500",
    imageAlt: "صورة تجريبية من picsum.photos",
    width: 800,
    height: 500,
  },
  {
    id: "pl_sample_json",
    kind: "json",
    title: "بيانات JSON مهيكلة",
    createdAt: new Date().toISOString(),
    source: "manual",
    json: {
      المنتج: "حقيبة يد جلدية",
      السعر: 4500,
      العملة: "DZD",
      متوفر: true,
      ألوان: ["أسود", "بني"],
    },
  },
];
