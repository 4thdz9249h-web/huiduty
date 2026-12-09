/* 本地存储：IndexedDB → localStorage → 内存 三级降级 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DeepStore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const DB_NAME = 'xuliao-local';
  const STORE = 'conversations';
  const LS_PREFIX = 'xuliao.conv.';

  let backend = 'memory';
  let dbPromise = null;
  const mem = new Map();

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!root.indexedDB) return reject(new Error('no indexedDB'));
      let req;
      try { req = root.indexedDB.open(DB_NAME, 1); } catch (e) { return reject(e); }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('indexedDB open failed'));
      req.onblocked = () => reject(new Error('indexedDB blocked'));
    });
    return dbPromise;
  }

  function idbReq(mode, fn) {
    return openDB().then(db => new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(STORE, mode); } catch (e) { return reject(e); }
      const store = tx.objectStore(STORE);
      let request;
      try { request = fn(store); } catch (e) { return reject(e); }
      tx.oncomplete = () => resolve(request && request.result);
      tx.onerror = () => reject(tx.error || new Error('indexedDB transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('indexedDB aborted'));
    }));
  }

  function lsKeys() {
    const out = [];
    try {
      for (let i = 0; i < root.localStorage.length; i++) {
        const k = root.localStorage.key(i);
        if (k && k.startsWith(LS_PREFIX)) out.push(k);
      }
    } catch (e) { /* 隐私模式 */ }
    return out;
  }

  async function init() {
    try {
      await openDB();
      backend = 'indexedDB';
      return backend;
    } catch (e) {
      try {
        root.localStorage.setItem('xuliao.probe', '1');
        root.localStorage.removeItem('xuliao.probe');
        backend = 'localStorage';
      } catch (e2) {
        backend = 'memory';
      }
      return backend;
    }
  }

  async function getAll() {
    if (backend === 'indexedDB') {
      try { return (await idbReq('readonly', s => s.getAll())) || []; }
      catch (e) { backend = 'memory'; }
    }
    if (backend === 'localStorage') {
      const out = [];
      for (const k of lsKeys()) {
        try { const v = JSON.parse(root.localStorage.getItem(k)); if (v && v.id) out.push(v); } catch (e) {}
      }
      return out;
    }
    return Array.from(mem.values());
  }

  async function put(conv) {
    if (backend === 'indexedDB') {
      try { await idbReq('readwrite', s => s.put(conv)); return true; }
      catch (e) { backend = 'localStorage'; }
    }
    if (backend === 'localStorage') {
      try { root.localStorage.setItem(LS_PREFIX + conv.id, JSON.stringify(conv)); return true; }
      catch (e) { backend = 'memory'; mem.set(conv.id, conv); return false; }
    }
    mem.set(conv.id, conv);
    return false;
  }

  async function remove(id) {
    if (backend === 'indexedDB') {
      try { await idbReq('readwrite', s => s.delete(id)); return; } catch (e) { backend = 'memory'; }
    }
    if (backend === 'localStorage') {
      try { root.localStorage.removeItem(LS_PREFIX + id); return; } catch (e) {}
    }
    mem.delete(id);
  }

  async function clear() {
    if (backend === 'indexedDB') {
      try { await idbReq('readwrite', s => s.clear()); return; } catch (e) { backend = 'memory'; }
    }
    if (backend === 'localStorage') {
      for (const k of lsKeys()) { try { root.localStorage.removeItem(k); } catch (e) {} }
      return;
    }
    mem.clear();
  }

  function backendName() { return backend; }

  function estimate(convs) {
    try { return JSON.stringify(convs).length; } catch (e) { return 0; }
  }

  return { init, getAll, put, remove, clear, backendName, estimate };
});
