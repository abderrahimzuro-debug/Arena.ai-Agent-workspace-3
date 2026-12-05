import React from "react";
import { createRoot } from "react-dom/client";
import { AppUiProvider } from "@canva/app-ui-kit";
import "@canva/app-ui-kit/styles.css";
import "./styles.css";
import { App } from "./app.js";

const container = document.getElementById("root");
if (!container) {
  throw new Error("عنصر #root غير موجود في صفحة تطبيق Canva");
}

createRoot(container).render(
  <React.StrictMode>
    <AppUiProvider>
      <App />
    </AppUiProvider>
  </React.StrictMode>,
);
