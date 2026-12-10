import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./theme/fonts.css";
import "./theme/tokens.gen.css";
import "./theme/base.css";
import "./theme/motion.css";
import { App } from "./App";
import { tauriClient, tauriShell, tauriWindow } from "./core/tauri";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");
createRoot(root).render(
  <StrictMode>
    <App client={tauriClient} shell={tauriShell} windowControl={tauriWindow} />
  </StrictMode>,
);
