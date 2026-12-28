import path from 'node:path';

import { defineConfig } from 'vite';

import packageJson from './package.json';

export default defineConfig({
  build: {
    sourcemap: false,
    lib: {
      entry: path.resolve(__dirname, 'src/index.ts'),
      formats: ['es'],
      fileName: 'index',
    },
    rollupOptions: {
      external: [
        ...Object.keys(packageJson.peerDependencies),
        ...Object.keys(packageJson.dependencies),
        /^@tetherto\/wdk-wallet\//,
      ],
    },
  },
});
