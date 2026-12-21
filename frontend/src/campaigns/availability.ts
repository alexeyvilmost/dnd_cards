// Vite proxies the local API. A deployed UI must explicitly opt in at startup.
export function campaignsEnabled(): boolean {
  return import.meta.env.DEV || (typeof document !== 'undefined' && document.documentElement.dataset.campaigns === '1');
}

// Only a production container explicitly configured for discovery may probe.
// The optional service must attest to its opt-in and a readable schema.
export async function discoverCampaigns() {
  if (document.documentElement.dataset.campaigns !== 'detect') return;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 2500);
  try {
    const r = await fetch('/campaigns-api/health', { signal: controller.signal, credentials: 'omit',
      cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' });
    if (!r.ok) return;
    const data = await r.json();
    if (data.service === 'campaigns' && data.status === 'ok' && (data.schema === 3 || data.schema === 4) &&
        data.database === 'ok' && data.enabled === true && document.documentElement.dataset.campaigns === 'detect') {
      document.documentElement.dataset.campaigns = '1';
    }
  } catch { /* The core application remains available independently. */ }
  finally { window.clearTimeout(timer); }
}
