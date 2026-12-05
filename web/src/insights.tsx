import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { InsightsApp } from "./InsightsApp.tsx";
import "./styles/index.css";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <InsightsApp />
    </StrictMode>,
  );
}
