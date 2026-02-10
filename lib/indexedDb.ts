const DB_NAME = "SolanaKit";
const DB_VERSION = 1;
const KEYPAIR_STORE = "MyKeyPairStore";
const KEYPAIR_KEY = "myStoredKey";

export async function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (e) => {
      const db = (e.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(KEYPAIR_STORE)) {
        db.createObjectStore(KEYPAIR_STORE);
      }
    };
    request.onsuccess = (e) => {
      resolve((e.target as IDBOpenDBRequest).result);
    };
    request.onerror = (e) => {
      reject((e.target as IDBOpenDBRequest).error);
    };
  });
}

export async function saveKeyPair(keyPair: CryptoKeyPair): Promise<void> {
  const db = await openDatabase();
  const transaction = db.transaction(KEYPAIR_STORE, "readwrite");
  const store = transaction.objectStore(KEYPAIR_STORE);
  return new Promise((resolve, reject) => {
    const request = store.put(keyPair, KEYPAIR_KEY);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

export async function getKeyPair(): Promise<CryptoKeyPair | null> {
  const db = await openDatabase();
  const transaction = db.transaction(KEYPAIR_STORE, "readonly");
  const store = transaction.objectStore(KEYPAIR_STORE);
  return new Promise((resolve, reject) => {
    const request = store.get(KEYPAIR_KEY);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

export async function deleteKeyPair(): Promise<void> {
  const db = await openDatabase();
  const transaction = db.transaction(KEYPAIR_STORE, "readwrite");
  const store = transaction.objectStore(KEYPAIR_STORE);
  return new Promise((resolve, reject) => {
    const request = store.delete(KEYPAIR_KEY);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}
