import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// Stand-Endpoint: liefert live aus git, WELCHER Stand der Server ausliefert
// (Branch, Commit, uncommitted-Aenderungen, Arbeitsverzeichnis). Damit ist
// jederzeit pruefbar, ob Browser und Repo auf demselben Stand sind:
//   curl http://127.0.0.1:5173/__stand.json   muss zu `git log -1` passen.
// Der Badge in der UI liest denselben Endpoint zur Laufzeit.
const { execSync } = await import('node:child_process') as {
  execSync: (cmd: string, opts?: { encoding: string }) => string;
};
function readStand() {
  const cwd = (globalThis as any).process?.cwd?.() ?? '?';
  try {
    return {
      branch: execSync('git branch --show-current', { encoding: 'utf8' }).trim(),
      commit: execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim(),
      dirty: execSync('git status --porcelain', { encoding: 'utf8' }).trim().length > 0,
      cwd,
    };
  } catch {
    return { branch: '?', commit: '?', dirty: false, cwd };
  }
}
function standPlugin(): Plugin {
  const attach = (server: any) => {
    for (const p of ['/__stand.json', '/todo-flow/__stand.json']) {
      server.middlewares.use(p, (_req: any, res: any) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(readStand()));
      });
    }
  };
  return { name: 'todo-flow-stand', configureServer: attach, configurePreviewServer: attach } as Plugin;
}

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
  plugins: [react(), debugStatePlugin(), standPlugin()],
  server: {
    port: 5173,
    host: true,
  },
});
