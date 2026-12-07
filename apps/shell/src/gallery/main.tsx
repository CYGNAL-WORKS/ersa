import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../theme/fonts.css";
import "../theme/tokens.gen.css";
import "../theme/base.css";
import "../theme/motion.css";
import { Gallery, expectedThrow } from "./Gallery";

// `?component=Chip&theme=dark` shows one section alone; the full gallery otherwise.
const params = new URLSearchParams(window.location.search);
const only = { component: params.get("component"), theme: params.get("theme") };

const root = document.getElementById("root");
if (!root) throw new Error("gallery.html has no #root");
// A specimen that throws on purpose logs nothing; any other error a boundary catches is logged as React would.
createRoot(root, {
  onCaughtError(error, info) {
    if (!expectedThrow(info.componentStack)) console.error(error, info.componentStack);
  },
}).render(
  <StrictMode>
    <Gallery only={only} />
  </StrictMode>,
);
