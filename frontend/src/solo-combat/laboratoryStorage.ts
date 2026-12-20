// A lightweight presence check for navigation, without loading the rules engine.
export const laboratoryKey = (id: string) => `bagofholding:combat-lab:${id}`;
export function readStoredLaboratoryScene(id: string): string | null {
  try { return localStorage.getItem(laboratoryKey(id)); }
  catch { throw Error('Браузер не разрешил прочитать локальную сцену.'); }
}
export function hasLaboratorySession(id: string) { return readStoredLaboratoryScene(id) !== null; }
