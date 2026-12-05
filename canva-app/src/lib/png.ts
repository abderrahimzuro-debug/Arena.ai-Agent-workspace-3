/**
 * تحويل SVG إلى PNG داخل المتصفح عبر Canvas — المسار الذي نلجأ إليه
 * عندما يفضّل المستخدم PNG على SVG (أو عندما ترفض Canva عناصر SVG معينة).
 * يعمل في بيئة المتصفح فقط (داخل iframe تطبيق Canva).
 */
export async function svgToPngDataUrl(svg: string, scale = 2): Promise<string> {
  if (typeof document === "undefined") {
    throw new Error("تحويل PNG متاح فقط داخل متصفح تطبيق Canva");
  }
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    const width = img.naturalWidth || 1200;
    const height = img.naturalHeight || 800;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("تعذّر إنشاء سياق Canvas للرسم");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("فشل تحميل SVG للرسم كـ PNG"));
    img.src = url;
  });
}
