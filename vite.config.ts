import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";

export default defineConfig(({ mode }) => ({
  server: {
    host: "localhost",
    port: 3000,
    historyApiFallback: {
      index: "/index.html",
    },
    proxy: {
      '/api': {
        target: 'http://localhost:8788',
        changeOrigin: true,
      },
    },
  },
  plugins: [
    {
      // Amazon Appstore build is COMPLETELY FREE: replace any auth/pricing/
      // subscription/billing modules with neutral stubs so no login/sign-up,
      // Razorpay, checkout or purchase UI/code is ever bundled into the APK.
      name: 'equyvo-amazon-free-stubs',
      enforce: 'pre',
      resolveId(source: string) {
        if (process.env.VITE_STORE_CHANNEL !== 'amazon') return null;
        const norm = source.replace(/\\/g, '/');
        if (/(^|\/)(pages\/AuthPage|pages\/PricingPage|pages\/SubscriptionFeaturesPage|lib\/billing)(\.(tsx?|jsx?))?$/.test(norm)) {
          const file = norm.includes('billing')
            ? 'billing.ts'
            : norm.includes('AuthPage')
              ? 'AuthPage.tsx'
              : norm.includes('SubscriptionFeaturesPage')
                ? 'SubscriptionFeaturesPage.tsx'
                : 'PricingPage.tsx';
          return path.resolve(__dirname, 'src/amazon-stubs', file);
        }
        return null;
      },
    },
    react(),
    {
      name: 'performance-monitor',
      generateBundle(options, bundle) {
        console.log('Bundle Analysis:');
        let totalSize = 0;
        Object.entries(bundle).forEach(([fileName, chunk]) => {
          if (chunk.type === 'chunk') {
            const sizeKB = (chunk.code.length / 1024).toFixed(2);
            totalSize += chunk.code.length;
            console.log(`${fileName}: ${sizeKB} KB`);
          }
        });
        const totalSizeKB = (totalSize / 1024).toFixed(2);
        const totalSizeMB = (totalSize / 1024 / 1024).toFixed(2);
        console.log(`  Total: ${totalSizeKB} KB (${totalSizeMB} MB)`);
        Object.entries(bundle).forEach(([fileName, chunk]) => {
          if (chunk.type === 'chunk' && chunk.code.length > 500000) {
            console.warn(`Large chunk detected: ${fileName} (${(chunk.code.length / 1024).toFixed(2)} KB)`);
          }
        });
      }
    }
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        // NOTE: no custom manualChunks. A previous function-form manualChunks
        // (vendor/router/components/hooks/utils/pages) created STATIC import
        // cycles between chunks (vendor -> components -> router -> vendor,
        // via the shared dynamic-import preload helper). With cycles, chunk
        // evaluation order is no longer topological, so react-router's
        // module-level `React.createContext()` ran while React was still
        // undefined -> "Cannot read properties of undefined (reading
        // 'createContext')" in production. Letting Rollup/Vite choose the
        // splitting keeps the graph acyclic and evaluation order safe.
        chunkFileNames: 'js/[name]-[hash].js',
        entryFileNames: 'js/[name]-[hash].js',
        assetFileNames: (assetInfo) => {
          const name = assetInfo.name || '';
          const info = name.split('.');
          const ext = info[info.length - 1] || '';
          if (/\.(mp4|webm|ogg|mp3|wav|flac|aac)(\?.*)?$/i.test(name)) return 'media/[name]-[hash].[ext]';
          if (/\.(png|jpe?g|gif|svg|ico|webp)(\?.*)?$/i.test(name)) return 'images/[name]-[hash].[ext]';
          if (/\.(woff2?|eot|ttf|otf)(\?.*)?$/i.test(name)) return 'fonts/[name]-[hash].[ext]';
          return 'assets/[name]-[hash].[ext]';
        },
      },
    },
    chunkSizeWarningLimit: 1000,
    minify: 'esbuild' as const,
    sourcemap: mode === 'development',
    // 'esnext' shipped syntax older Android System WebViews cannot parse.
    // 'modules' targets browsers with ES modules + a conservative ES level.
    target: 'modules',
    cssMinify: true,
    cssCodeSplit: true,
    modulePreload: { polyfill: true },
    reportCompressedSize: true,
    dynamicImportVars: true,
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-router-dom', '@radix-ui/react-slot', 'lucide-react', 'date-fns', 'clsx', 'tailwind-merge', 'class-variance-authority'],
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || mode),
    global: 'globalThis',
  },
  experimental: {
    renderBuiltUrl(filename, { hostType }) {
      if (hostType === 'js') return { js: '/' + filename };
      return { relative: true };
    },
  },
}));
