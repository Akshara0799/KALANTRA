/**
 * Docks Tantra's panel on the right of the Kalantra web app. The editor's
 * canvas is narrowed by CSS (styles.css); eframe follows the canvas size.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { DesktopFooter } from "./DesktopFooter";
import { installDesktopBridge } from "./desktop-bridge";
import "./styles.css";

// In the desktop editor's web view: reach the editor through its message channel (ADR 0012).
const desktop = installDesktopBridge();

const host = document.createElement("aside");
host.id = "tantra-dock";
host.setAttribute("aria-label", "Tantra assistant");
document.body.appendChild(host);
// On the web the panel docks beside the editor's canvas; on the desktop it is the whole web view.
document.documentElement.classList.add(desktop ? "tantra-desktop" : "tantra-docked");

createRoot(host).render(
  <StrictMode>
    <App />
    {desktop && <DesktopFooter />}
  </StrictMode>,
);
