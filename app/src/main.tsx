import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { EnvProvider } from "./ui/env";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <EnvProvider>
      <App />
    </EnvProvider>
  </StrictMode>,
);
