import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// Debug-State-Reporting: Die App postet im #debug-Modus ihren Ist-Zustand und
// jede Aktion an POST /__debug/state; gelesen wird per GET /__debug/state bzw.
// GET /__debug/actions. Browser-unabhängig (funktioniert auch aus dem daily Firefox).
function debugStatePlugin(): Plugin {
  let lastState: unknown = null;
  let lastActions: unknown[] = [];
  const attach = (server: any) => {
    server.middlewares.use('/__debug/state', (req: any, res: any) => {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c: any) => (body += c));
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            lastState = parsed;
            if (Array.isArray(parsed?.actions)) lastActions = parsed.actions;
          } catch { /* ignorieren */ }
          res.setHeader('Content-Type', 'application/json');
          res.end('{"ok":true}');
        });
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ state: lastState, actions: lastActions }));
    });
  };
  return { name: 'todo-flow-debug-state', configureServer: attach, configurePreviewServer: attach } as Plugin;
}

export default defineConfig({
  plugins: [react(), debugStatePlugin()],
  server: {
    port: 5173,
    host: true,
  },
});
