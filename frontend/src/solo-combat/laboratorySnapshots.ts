// Keep extra copies out of localStorage's small per-origin quota. Snapshots
// are immutable. Only the active lab session owns the pointers to them.
export interface LaboratorySnapshots {
  add: (scene: string) => Promise<string>;
  get: (key: string) => Promise<string | undefined>;
  remove: (key: string) => Promise<void>;
}

function snapshotRequest<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('bagofholding-combat-lab', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('scenes');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction('scenes', mode);
        const request = operation(tx.objectStore('scenes'));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      } catch (reason) { reject(reason); }
      finally { db.close(); }
    };
  });
}

export const laboratorySnapshots: LaboratorySnapshots = {
  add: async scene => {
    // Independent of the store lifetime: clearing only IndexedDB must not
    // make an older local pointer resolve to another scene's newly used ID.
    const key = crypto.getRandomValues(new Uint32Array(4)).join('-');
    await snapshotRequest('readwrite', store => store.add(scene, key));
    return key;
  },
  get: key => snapshotRequest('readonly', store => store.get(key)),
  remove: key => snapshotRequest('readwrite', store => store.delete(key)),
};
