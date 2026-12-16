import { readPackageUp } from "read-package-up";
import { defineConfig } from "vite";

const pkg = (await readPackageUp())!.packageJson;
const externals = Object.keys(pkg.dependencies || {});

export default defineConfig({
  build: {
    lib: {
      entry: {
        index: "src/index.ts",
        cli: "src/cli.ts",
      },
      formats: ["es"],
    },
    rollupOptions: {
      external: (id) => {
        return (
          id.startsWith("node:") ||
          externals.some((name) => id === name || id.startsWith(`${name}/`))
        );
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
      },
      treeshake: {
        moduleSideEffects: false,
      },
    },
  },
});
