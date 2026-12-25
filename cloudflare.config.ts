import { defineConfig } from "cf/config";

// Keep the custom not-found page limited to Worker Previews until CDN
// migration and production hosting have been explicitly approved.
export default defineConfig(({ isPreview }) => ({
  worker: {
    name: "gisneyland-github-io",
    compatibilityDate: "2026-12-25",
    assets: {
      notFoundHandling: isPreview ? "404-page" : "none"
    }
  }
}));
