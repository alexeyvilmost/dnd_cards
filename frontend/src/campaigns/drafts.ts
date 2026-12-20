import type { CampaignFile } from './types';

// Keep a tab-local copy so another editor's save cannot acknowledge this
// tab's unsubmitted changes. Preserve the existing browser-wide recovery key.
export function readDraft(key: string): CampaignFile | undefined {
  const raw = sessionStorage.getItem(key) ?? localStorage.getItem(key);
  return raw ? JSON.parse(raw) : undefined;
}

export function writeDraft(key: string, file?: CampaignFile) {
  const previous = sessionStorage.getItem(key);
  const shared = localStorage.getItem(key);
  const current = file ? JSON.stringify(file) : null;
  if (current) sessionStorage.setItem(key, current);
  else sessionStorage.removeItem(key);
  if (!shared || previous === shared) {
    if (current) localStorage.setItem(key, current);
    else localStorage.removeItem(key);
  }
}

export function acknowledgeSave(key: string, submitted: CampaignFile, accepted: CampaignFile) {
  const cached = sessionStorage.getItem(key);
  if (!cached) return;
  if (cached === JSON.stringify(submitted)) return writeDraft(key);
  const newer = JSON.parse(cached) as CampaignFile;
  if (newer.id === submitted.id && newer.revision === submitted.revision) {
    writeDraft(key, { ...newer, revision: accepted.revision, updated_at: accepted.updated_at });
  }
}
