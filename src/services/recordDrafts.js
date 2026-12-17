// Each draft belongs to one account, operation and record (or investment position).
export function draftKey(userId, categoryId, record, seed) {
  if (!userId || (record && record.user_id !== userId)) return null;
  const key = [userId, categoryId];
  if (record) key.push('edit', record.id);
  else if (categoryId === 'investment' && seed?.recordType) {
    key.push('trade', seed.recordType, seed.market, seed.symbol || seed.assetName);
  } else if (categoryId === 'annual_leave' && seed?.recordType) {
    key.push(seed.recordType, seed.year);
  } else key.push('new');
  return JSON.stringify(key);
}

// Persist only editable fields and the calculation modes that affect their meaning.
// IndexedDB supports structured cloning the compressed File objects directly.
export function draftFields(category, form, seed) {
  const keys = new Set(['weather', 'deliveryTotalMode', 'travelTotalMode', 'exchangeRate', 'diningShare', 'discountAmount', 'paymentMethod']);
  for (const field of category.fields) {
    if (field.readOnly) continue;
    keys.add(field.id);
    if (field.type === 'dateRange') {
      keys.add(field.startId);
      keys.add(field.endId);
    }
  }
  const fields = Object.fromEntries(Object.entries(form).filter(([key]) => keys.has(key)));
  if (category.id === 'investment' && seed?.recordType) {
    // A position's live quote, quantity and cost basis are not user edits.
    for (const key of ['recordType', 'assetName', 'symbol', 'market', 'investmentType']) delete fields[key];
    if (seed.recordType === 'sell') delete fields.avgBuyPrice;
    for (const key of ['currentPrice', 'soldQuantity', 'sellPrice']) {
      if (fields[key] === seed[key]) delete fields[key];
    }
  }
  if (Array.isArray(fields.photos)) {
    // Resolve existing previews from the current record when it is reopened.
    fields.photos = fields.photos.filter(Boolean).map(({ file, path, width, height, size, type }) =>
      file ? { file, width, height, size, type } : { path });
  }
  return fields;
}

export function restoreDraftFields(initial, draft, positionTrade) {
  const next = { ...initial, ...draft };
  if (Array.isArray(draft.photos)) {
    next.photos = draft.photos.map(photo => photo.file ? photo
      : initial.photos?.find(source => source.path === photo.path)).filter(Boolean);
  }
  if (next.payRelation !== '더치페이') delete next.diningShare;
  if (positionTrade) {
    for (const key of ['assetName', 'symbol', 'investmentType', 'market', 'recordType', 'availableQuantity']) {
      next[key] = initial[key];
    }
    // Never use an old cost basis or sellable quantity from a previous session.
    if (initial.recordType === 'sell') next.avgBuyPrice = initial.avgBuyPrice;
  }
  return next;
}

let connection;

function openDatabase() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open('goodlife-record-drafts', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('drafts');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); connection = null; };
        db.onclose = () => { connection = null; };
        resolve(db);
      };
    }).catch(error => { connection = null; throw error; });
  }
  return connection;
}

export async function loadDraft(key) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction('drafts').objectStore('drafts').get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

// Compare and replace in one transaction. A late save in another tab must not
// erase a newer draft or bring an already discarded one back to life.
export async function replaceDraft(key, previousRevision, next) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('drafts', 'readwrite');
    const store = transaction.objectStore('drafts');
    const current = store.get(key);
    current.onsuccess = () => {
      if ((current.result?.revision ?? null) !== previousRevision) {
        transaction.abort();
        return;
      }
      if (next) store.put(next, key);
      else store.delete(key);
    };
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || new Error('draft-conflict'));
  });
}
