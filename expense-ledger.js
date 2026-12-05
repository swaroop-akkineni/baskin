import { createHash } from 'node:crypto';

export const reviewHash = (parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);

export async function openExpenseLedger(storage, root, stored) {
  const stateKey = root + 'expenses/state.json';
  // Commit the status and allocation together, after all referenced details exist.
  const detailFields = ['expense', 'report', 'resolution'];
  const detailKey = (id, field, slot) => root + 'expenses/' + id + '/' + field + '-' + slot + '.json';
  async function storeDetails(entry, previous = {}) {
    const row = { ...entry };
    for (const field of detailFields) {
      if (entry[field] == null) continue;
      const hash = reviewHash(entry[field]);
      const old = previous[field + 'Ref'];
      delete row[field];
      // Only overwrite the inactive slot. The ledger switches slots after all writes finish.
      const ref = old?.hash === hash ? old : { slot: old?.slot === 0 ? 1 : 0, hash };
      row[field + 'Ref'] = ref;
      if (ref !== old) await storage.write(detailKey(entry.id, field, ref.slot), entry[field]);
    }
    return row;
  }

  async function loadDetails(row) {
    const entry = { ...row };
    await Promise.all(detailFields.map(async (field) => {
      const ref = row[field + 'Ref'];
      if (!ref) return;
      if (ref.slot !== 0 && ref.slot !== 1) throw new Error('Invalid expense detail reference: ' + row.id);
      const value = await storage.read(detailKey(row.id, field, ref.slot));
      if (value == null || ref.hash !== reviewHash(value)) {
        throw new Error('Invalid stored expense review detail: ' + row.id + '/' + field);
      }
      entry[field] = value;
      delete entry[field + 'Ref'];
    }));
    return entry;
  }

  stored ??= await storage.read(stateKey) || {};
  if (Object.hasOwn(stored, 'version') && stored.version !== 2) throw new Error('Unsupported expense ledger version.');
  const legacy = stored.version !== 2;
  let ledger = legacy ? {} : stored.entries;
  const entries = {};
  const rows = Object.values(legacy ? stored : ledger);
  for (let i = 0; i < rows.length; i += 8) {
    const batch = rows.slice(i, i + 8);
    const values = await Promise.all(batch.map((row) => legacy ? storeDetails(row) : loadDetails(row)));
    batch.forEach(({ id }, index) => {
      if (legacy) ledger[id] = values[index];
      entries[id] = legacy ? batch[index] : values[index];
    });
  }
  // A failed migration leaves the old state readable. Staging writes can be repeated.
  if (legacy && rows.length) await storage.write(stateKey, { version: 2, entries: ledger });
  let unconfirmed;
  async function reconcile() {
    if (!unconfirmed) return;
    const { entry, row, next } = unconfirmed;
    const stored = await storage.read(stateKey);
    unconfirmed = undefined;
    if (JSON.stringify(stored?.entries?.[entry.id]) !== JSON.stringify(row)) return;
    ledger = next;
    entries[entry.id] = entry;
    return entry;
  }
  async function save(entry) {
    const row = await storeDetails(entry, ledger[entry.id]);
    const next = { ...ledger, [entry.id]: row };
    try {
      await storage.write(stateKey, { version: 2, entries: next });
    } catch (error) {
      // A lost acknowledgment may mean the new slot is already active. Resolve it before reusing either slot.
      unconfirmed = { entry, row, next };
      if (await reconcile()) return entry;
      throw error;
    }
    ledger = next;
    entries[entry.id] = entry;
    return entry;
  }
  return { entries, save, reconcile };
}
