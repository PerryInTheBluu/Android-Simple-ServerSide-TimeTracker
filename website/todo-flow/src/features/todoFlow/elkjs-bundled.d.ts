// Typsicherer Import für die gebundelte ELK-Variante (läuft direkt im Browser,
// ohne extra Worker-Datei, funktioniert out-of-the-box mit Vite).
declare module 'elkjs/lib/elk.bundled.js' {
  import ELK from 'elkjs';
  export default ELK;
}
