import React from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, HashRouter } from "react-router";
import { DashboardApp } from "./App";
import { desktop } from "./platform/desktop";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/inter/vietnamese-700.css";
import "@fontsource/jetbrains-mono/400.css";
import "./styles.css";
const Router = desktop ? HashRouter : BrowserRouter;
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Router>
      <DashboardApp />
    </Router>
  </React.StrictMode>,
);
