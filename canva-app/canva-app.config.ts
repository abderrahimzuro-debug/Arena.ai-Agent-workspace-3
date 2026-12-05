import { defineConfig } from "@canva/app-scripts";

/**
 * إعدادات تطبيق Canva الرسمية (@canva/app-scripts + Rsbuild).
 * خادم التطوير المحلي على المنفذ 8080 — وهو نفسه الذي تضع رابطه في
 * بوابة مطوري Canva كـ App preview URL أثناء التطوير.
 */
export default defineConfig({
  entry: "./src/index.tsx",
  devServer: {
    port: 8080,
  },
});
