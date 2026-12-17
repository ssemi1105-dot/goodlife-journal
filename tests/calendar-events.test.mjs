import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';

let server, storage, backup, cleanEvent, isPersonalEvent, eventsInMonth, toExportRecord, exportFinance, buildCalendarMonth;
before(async () => {
  server = await createServer({ appType: 'custom', envFile: false, server: { middlewareMode: true }, logLevel: 'silent' });
  storage = await server.ssrLoadModule('/src/services/recordStorage.js');
  backup = await server.ssrLoadModule('/src/services/backupRestore.js');
  ({ cleanEvent, isPersonalEvent, eventsInMonth } = await server.ssrLoadModule('/src/utils/personalEvents.js'));
  ({ toExportRecord, exportFinance } = await server.ssrLoadModule('/src/components/DataExportPanel.jsx'));
  ({ buildCalendarMonth } = await server.ssrLoadModule('/src/utils/calendar.js'));
});
after(async () => { await server?.close(); });

const owner = 'alice';
const category = '__calendar_event';
const date = '2028-02-29';
const event = { title: '도서관', date, endDate: date, startTime: '10:00', endTime: '11:00', memo: '책 반납' };
const original = () => ({
  user_id: owner, id: crypto.randomUUID(), category_id: category, title: event.title, data: { ...event },
  occurred_on: date, amount: 0, income_amount: 0, rating: null, visibility: 'private',
  created_at: '2026-12-17T03:14:00.000Z', updated_at: '2026-12-17T03:15:00.000Z',
});
const envelope = (...records) => ({ ownerId: owner, schemaVersion: 2, exportType: 'goodlife-journal', records, recordCount: records.length });
const active = () => true;
const conflict = { code: 'RECORD_CONFLICT' };

// Supabase stub with conditional writes, including conflicting IDs in a foreign account.
function clientFor(...initial) {
  const rows = new Map(initial.map(row => [row.id, structuredClone(row)]));
  const writes = [];
  return {
    rows, writes,
    from(table) {
      assert.equal(table, 'records');
      const filters = [];
      let patch;
      const match = () => [...rows.values()].find(row => filters.every(([key, value]) => row[key] === value));
      return {
        eq(key, value) { filters.push([key, value]); return this; },
        select() { return this; },
        maybeSingle() { return { data: match() || null }; },
        update(values) { patch = values; return this; },
        single() {
          const row = match();
          if (!row) return { error: { code: 'PGRST116' } };
          const saved = { ...row, ...patch };
          writes.push(saved);
          rows.set(row.id, saved);
          return { data: saved };
        },
        insert(values) {
          const batch = Array.isArray(values) ? values : [values];
          const result = batch.some(row => rows.has(row.id)) ? { error: { code: '23505' } } : { data: batch[0] };
          if (!result.error) {
            writes.push(...batch);
            for (const row of batch) rows.set(row.id, row);
          }
          return Array.isArray(values) ? result : { select: () => ({ single: () => result }) };
        },
      };
    },
  };
}

const params = row => ({ userId: owner, categoryId: category, recordId: row.id, existingRecord: row, formData: row.data });

test('personal event validation handles leap dates, overnight and all-day boundaries, and strips unrelated fields', () => {
  assert.deepEqual(cleanEvent({ title: '  산책  ', date, photos: ['ignored'], amount: 1000 }),
    { title: '산책', date, endDate: date, startTime: '', endTime: '', memo: '' });
  const overnight = { ...event, endDate: '2028-03-01', startTime: '23:59', endTime: '00:00' };
  assert.deepEqual(cleanEvent(overnight), overnight);
  const maximum = { ...event, title: '가'.repeat(100), memo: '나'.repeat(2000) };
  assert.deepEqual(cleanEvent(maximum), maximum);
  for (const patch of [
    { date: '2027-02-29' }, { date: '2028-2-29' }, { endDate: '2028-02-28' }, { endDate: '2028-02-30' },
    { startTime: '09:60' }, { endTime: '24:00' }, { startTime: '' }, { endTime: '' }, { startTime: '9:15' },
    { startTime: '11:00' }, { endTime: '09:59' }, { memo: {} }, { memo: '나'.repeat(2001) },
    { title: '   ' }, { title: '가'.repeat(101) }, { title: 1 },
  ]) assert.throws(() => cleanEvent({ ...event, ...patch }));
});

test('multi-day schedules cover both endpoints, including leap day and New Year, with chronological daily ordering', () => {
  const starts = { ...original(), data: { ...event, date: '2027-12-31', endDate: '2028-03-01' } };
  const morning = original();
  const allDay = { ...original(), data: cleanEvent({ date, title: '휴일' }) };
  const late = { ...original(), data: { ...event, startTime: '19:00', endTime: '20:00' } };
  const rows = [late, starts, morning, allDay];
  const snapshot = structuredClone(rows);
  const feb = eventsInMonth(rows, '2028-02');
  assert.equal(Object.keys(feb).length, 29);
  assert.deepEqual(feb['2028-02-01'], [starts]);
  assert.deepEqual(feb[date], [starts, allDay, morning, late]);
  assert.equal(feb[date][2], morning);
  assert.deepEqual(eventsInMonth(rows, '2027-12'), { '2027-12-31': [starts] });
  assert.deepEqual(eventsInMonth(rows, '2028-03'), { '2028-03-01': [starts] });
  assert.deepEqual(eventsInMonth(rows, '2028-04'), {});
  assert.deepEqual(rows, snapshot);
});

test('invalid and reversed date ranges cannot produce spurious scheduled days', () => {
  const malformed = [{ date: '2028-02-30' }, { date, endDate: '2028-02-01' }, { date, endDate: '2028-02-31' }, {}];
  const rows = malformed.map(data => ({ ...original(), data }));
  rows.push({ ...original(), category_id: 'workMeal' }, { ...original(), category_id: '__trash' });
  assert.deepEqual(eventsInMonth(rows, '2028-02'), {});
});

test('saving and replaying an event retains one private row, no photo references, no money or journal counts', async () => {
  const client = clientFor();
  const args = { userId: owner, recordId: crypto.randomUUID(), categoryId: category,
    formData: { ...event, amount: 20000, income_amount: 30000, rating: 5, photoPath: 'bob/a.jpg', visibility: 'shared' } };
  const saved = await storage.persistRecord(client, args);
  assert.ok(isPersonalEvent(saved));
  assert.equal(saved.user_id, owner);
  assert.equal(saved.visibility, 'private');
  assert.equal(saved.title, event.title);
  assert.equal(saved.occurred_on, event.date);
  assert.deepEqual(saved.data, event);
  assert.deepEqual([saved.amount, saved.income_amount, saved.rating], [0, 0, null]);
  assert.deepEqual(exportFinance(saved), { expense: 0, income: 0 });
  assert.deepEqual(buildCalendarMonth([saved], {}, '2028-02', date), { days: {}, undated: [] });
  assert.deepEqual(await storage.persistRecord(client, args), saved);
  await assert.rejects(storage.persistRecord(client, { ...args, formData: { ...event, title: '다른 일정' } }), conflict);
  assert.equal(client.writes.length, 1);
});

test('owner checks and duplicate keys prevent cross-account edits, inserts, trash and restoration', async () => {
  const foreign = { ...original(), user_id: 'bob' };
  const client = clientFor(foreign);
  await assert.rejects(storage.persistRecord(client, params(foreign)), /사용자/);
  await assert.rejects(storage.persistRecord(client, { ...params(foreign), existingRecord: null }), conflict);
  await assert.rejects(storage.moveToTrash(client, owner, foreign), /소유자/);
  await assert.rejects(storage.restoreFromTrash(client, owner, { ...foreign, category_id: '__trash' }, []), /소유자/);
  assert.deepEqual(client.writes, []);
  assert.deepEqual(client.rows.get(foreign.id), foreign);
});

test('an edit updates the day, stale edits and deletes conflict, and journal records cannot replace private events', async () => {
  const prior = original();
  const journal = { ...original(), category_id: 'idea', data: { date, title: '생각' } };
  const client = clientFor(prior, journal);
  const changed = { ...event, date: '2028-03-01', endDate: '2028-03-02', title: '여행' };
  const saved = await storage.persistRecord(client, { ...params(prior), formData: changed });
  assert.equal(saved.occurred_on, changed.date);
  assert.equal(saved.visibility, 'private');
  assert.deepEqual(saved.data, changed);
  assert.deepEqual(eventsInMonth([saved], '2028-02'), {});
  assert.deepEqual(Object.keys(eventsInMonth([saved], '2028-03')), ['2028-03-01', '2028-03-02']);
  await assert.rejects(storage.persistRecord(client, params(prior)), conflict);
  await assert.rejects(storage.moveToTrash(client, owner, prior), conflict);
  await assert.rejects(storage.persistRecord(client, { ...params(saved), categoryId: 'idea' }), conflict);
  await assert.rejects(storage.persistRecord(client, { ...params(journal), formData: event }), conflict);
  assert.equal(client.writes.length, 1);
});

test('conditional event updates reject a different record ID and advance a revision even when the local clock lags', async () => {
  const row = { ...original(), updated_at: '2099-01-01T01:00:00.000Z' };
  const other = { ...row, id: crypto.randomUUID() };
  const client = clientFor(row, other);
  await assert.rejects(storage.persistRecord(client, { ...params(row), recordId: other.id }), conflict);
  assert.equal(client.writes.length, 0);
  const saved = await storage.persistRecord(client, { ...params(row), formData: { ...event, memo: '변경' } });
  assert.ok(Date.parse(saved.updated_at) > Date.parse(row.updated_at));
  await assert.rejects(storage.persistRecord(client, params(row)), conflict);
  assert.equal(client.writes.length, 1);
});

test('the trash hides the title, restores only validated fields privately, and rejects a second restore', async () => {
  const row = original();
  const client = clientFor(row);
  const trash = await storage.moveToTrash(client, owner, row);
  assert.equal(storage.isTrashed(trash), true);
  assert.equal(trash.title, '');
  assert.equal(trash.visibility, 'private');
  assert.deepEqual(trash.data.record.data, event);
  await assert.rejects(storage.persistRecord(client, params(trash)), conflict);
  const invalid = structuredClone(trash);
  invalid.data.record.data.endDate = '2028-02-01';
  await assert.rejects(storage.restoreFromTrash(client, owner, invalid, []), /종료일/);
  const restored = await storage.restoreFromTrash(client, owner, trash, []);
  assert.ok(isPersonalEvent(restored));
  assert.equal(restored.id, row.id);
  assert.equal(restored.title, event.title);
  assert.equal(restored.visibility, 'private');
  assert.deepEqual(restored.data, event);
  assert.deepEqual([restored.amount, restored.income_amount], [0, 0]);
  await assert.rejects(storage.restoreFromTrash(client, owner, trash, []), conflict);
  assert.equal(client.writes.length, 2);
});

test('a real JSON export round-trips events and journal records privately and skips existing or trashed rows', async () => {
  const schedule = original();
  const journal = { ...original(), category_id: 'shopping', title: '빵집', data: { date, store: '빵집' }, amount: 13000 };
  const file = JSON.parse(JSON.stringify(envelope(...[schedule, journal].map(toExportRecord))));
  const { ownerId, ...legacyFile } = file;
  const legacy = backup.prepareBackup(legacyFile, owner, []);
  assert.equal(legacy.invalid, 1);
  assert.deepEqual(legacy.rows.map(row => row.category_id), ['shopping']);
  const client = clientFor();
  const plan = backup.prepareBackup(file, owner, []);
  assert.deepEqual(plan.rows.map(row => row.category_id), [category, 'shopping']);
  assert.equal(plan.invalid, 0);
  assert.deepEqual(await backup.restoreBackup(client, owner, plan, [], active), { restored: 2, skipped: 0 });
  const restored = client.rows.get(schedule.id);
  assert.equal(restored.user_id, owner);
  assert.equal(restored.visibility, 'private');
  assert.deepEqual(restored.data, event);
  assert.equal(restored.occurred_on, date);
  assert.equal(restored.amount, 0);
  assert.equal(client.rows.get(journal.id).amount, 13000);
  assert.equal(backup.prepareBackup(file, owner, client.writes).duplicates, 2);
  const trash = await storage.moveToTrash(clientFor(schedule), owner, schedule);
  const retry = backup.prepareBackup(file, owner, [trash, journal]);
  assert.deepEqual([retry.rows.length, retry.trashed, retry.duplicates], [0, 1, 1]);
  const late = backup.prepareBackup(file, owner, []);
  assert.deepEqual(await backup.restoreBackup(client, owner, late, [trash, journal], active), { restored: 0, skipped: 2 });
  assert.equal(client.writes.length, 2);
});

test('event backups reject foreign owners, switched sessions, nonzero amounts, attachments and contradictory dates', async () => {
  const row = original();
  const file = envelope(toExportRecord(row));
  const plan = backup.prepareBackup(file, owner, []);
  const client = clientFor();
  assert.throws(() => backup.prepareBackup(file, 'bob', []), /다른 계정/);
  assert.throws(() => backup.prepareBackup(envelope({ ...row, user_id: 'bob' }), owner, []), /다른 계정/);
  await assert.rejects(backup.restoreBackup(client, 'bob', plan, [], active), /계정/);
  await assert.rejects(backup.restoreBackup(client, owner, plan, [], () => false), /계정/);
  assert.deepEqual(client.writes, []);
  for (const patch of [
    { data: { ...event, title: ' ' } }, { data: { ...event, photos: [{ path: 'alice/photo.jpg' }] } },
    { data: { ...event, endTime: '10:00' } }, { amount: 3000 }, { income_amount: 1 }, { occurred_on: '2028-03-01' },
  ]) {
    const invalid = backup.prepareBackup(envelope({ ...row, ...patch }), owner, []);
    assert.equal(invalid.invalid, 1);
    assert.deepEqual(invalid.rows, []);
  }
});
