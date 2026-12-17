import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { startVisitorTracking } from "./lib/analytics/tracker";

createRoot(document.getElementById("root")!).render(<App />);

// Visitor analytics (docs/BACKEND.md). Runs after render, waits for the browser to be idle, and
// swallows its own errors, so it can never stop the portfolio from loading.
startVisitorTracking();
