import type { ArenaPayload } from "@arena-canva/shared";

/**
 * خطة إدراج نقية (بلا أي استدعاءات Canva) — تُستخدم للمعاينة في الواجهة
 * وللاختبارات، وتفصل «ماذا سنفعل بالحمولة؟» عن «كيف ننفّذ داخل Canva؟».
 */
export type InsertMode = "native" | "svg" | "png";

export interface InsertStep {
  /** نوع العنصر الذي سيُدرج في التصميم. */
  element: "richtext" | "table" | "image" | "svg-image" | "png-image";
  description: string;
}

export function describeInsertPlan(payload: ArenaPayload, mode: InsertMode = "native"): InsertStep[] {
  const steps: InsertStep[] = [];

  if (mode === "svg" || mode === "png") {
    if (payload.kind === "image" && (payload.imageUrl || payload.imageDataUrl)) {
      steps.push({ element: "image", description: "إدراج الصورة الأصلية كما هي" });
      return steps;
    }
    steps.push({
      element: mode === "svg" ? "svg-image" : "png-image",
      description:
        mode === "svg"
          ? "تحويل الحمولة إلى SVG ورفعه كصورة ثم إدراجه"
          : "تحويل الحمولة إلى SVG ثم رسمه PNG في المتصفح ورفعه كصورة",
    });
    return steps;
  }

  // الوضع الأصلي (native): عناصر Canva قابلة للتحرير مباشرة.
  if (payload.richText?.length || payload.text || payload.code || payload.json !== undefined) {
    steps.push({ element: "richtext", description: "إدراج نص منسق قابل للتحرير (عناوين/قوائم/فقرات)" });
  }
  if (payload.table) {
    steps.push({ element: "table", description: "إدراج جدول Canva أصلي قابل للتحرير" });
  }
  if (payload.svg && payload.kind === "svg") {
    steps.push({ element: "svg-image", description: "رفع SVG كصورة وإدراجه في التصميم" });
  }
  if (payload.imageUrl || payload.imageDataUrl) {
    steps.push({ element: "image", description: "رفع الصورة وإدراجها في التصميم" });
  }
  if (steps.length === 0) {
    steps.push({ element: "richtext", description: "إدراج نص الحمولة" });
  }
  return steps;
}

/** هل يمكن تحويل هذه الحمولة إلى SVG/PNG (أي ليست صورة خارجية فقط)؟ */
export function canRenderAsSvg(payload: ArenaPayload): boolean {
  return !(payload.kind === "image" && (payload.imageUrl || payload.imageDataUrl));
}
