// Mirror only optional classification metadata from the main WebView. No memo text.
(() => {
  function sync() {
    const raw = localStorage.getItem('mimo.agenda.v1') || '[]';
    const hints = JSON.parse(raw);
    if (!Array.isArray(hints)) return;
    const items = hints.filter(row => typeof row?.id === 'string' && row.intent)
      .map(row => ({id: row.id, kind: row.intent.kind, day: row.intent.day ?? null}));
    window.__TAURI_INTERNALS__.invoke('widget_intents', {items}).catch(() => {});
  }
  window.addEventListener('DOMContentLoaded', sync);
  window.addEventListener('mimo:agenda-changed', sync);
})();
