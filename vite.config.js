import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths so the build also works from a sub-folder (e.g. GitHub Pages).
  base: './',
  server: {
    // Listen on the LAN so you can open the game on a phone: http://<your-ip>:5173
    host: true,
    port: 5173,
  },
});
