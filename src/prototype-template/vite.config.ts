// The prototype's dev server. Riffbook's plugin comes first, so it tags the JSX before React's
// transform; React's gives hot reload that keeps the page's state.
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import riffbook from "./riffbook-plugin.js";

export default defineConfig({ plugins: [riffbook(), react()] });
