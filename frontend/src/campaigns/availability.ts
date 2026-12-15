// Vite proxies the local API. A deployed UI must explicitly opt in at startup.
export function campaignsEnabled(): boolean {
  return import.meta.env.DEV || (typeof document !== 'undefined' && document.documentElement.dataset.campaigns === '1');
}
