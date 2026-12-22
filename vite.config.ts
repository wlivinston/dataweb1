import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { readFileSync } from "fs";

// The text recogniser for W-2 pictures asks for its language file by a fixed
// name, so it cannot be an ordinary hashed asset. Keep the path in step with
// LANGUAGE_PATH in src/lib/tax/w2Ocr.ts (w2Scan.test.ts checks it).
const OCR_LANGUAGE = "ocr/eng-4.0.0-best-int/eng.traineddata.gz";
const ocrLanguage = (): Plugin => {
  const read = () =>
    readFileSync(path.resolve(__dirname, "node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"));
  return {
    name: "ocr-language",
    configureServer(server) {
      server.middlewares.use(`/${OCR_LANGUAGE}`, (_req, res) => {
        res.setHeader("Content-Type", "application/gzip");
        res.end(read());
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: OCR_LANGUAGE, source: read() });
    },
  };
};

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [
    react(),
    ocrLanguage()
  ].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}));
