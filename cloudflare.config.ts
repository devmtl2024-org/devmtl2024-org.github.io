import { defineConfig } from "cf/config";

export default defineConfig(({ isPreview, mode }) => ({
  accountId: "29354cd7722980e1d0a1a723c2e8df5b",
  worker: {
    name: "devmtl2024-org-github-io",
    compatibilityDate: "2026-12-01",
    assets: {
      notFoundHandling: "single-page-application",
    },
    workersDev: true,
    domains:
      isPreview || mode === "bootstrap" ? [] : ["www.dev-mtl.ca", "dev-mtl.ca"],
    observability: {
      enabled: true,
      traces: { enabled: true },
    },
  },
}));
