import { createRoot, hydrateRoot } from "react-dom/client";
// Shared styles first, then each feature's own, so a feature's rules win
// over shared rules of the same weight.
import "./globals.css";
import "./app-header.css";
import "./weekly-planner/weekly-planner.css";
import "./course-planner/course-planner.css";
import "./coach.css";
import { Page } from "./Page";

const root = document.getElementById("root")!;
// The build has drawn the page already (build/first-page.ts). The development server has not.
if (root.hasChildNodes()) hydrateRoot(root, <Page />);
else createRoot(root).render(<Page />);
