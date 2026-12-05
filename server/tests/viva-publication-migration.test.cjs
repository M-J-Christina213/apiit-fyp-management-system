const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

test('canonical-viva-meetings migration is additive and preserves existing schedule rows', async () => {
    const sql = await fs.readFile(path.join(__dirname, '../prisma/migrations/20261120090000_canonical_viva_meetings/migration.sql'), 'utf8');
    assert.doesNotMatch(sql, /^\s*(?:DELETE|TRUNCATE|DROP|ALTER)\b/im);
    const db = new PGlite();
    try {
        await db.exec('CREATE TABLE viva_schedules (id INTEGER PRIMARY KEY, outlook_event_id VARCHAR(255), status VARCHAR(30)); INSERT INTO viva_schedules VALUES (61, \'legacy-event\', \'PUBLISHED\');');
        await db.exec(sql);
        await db.exec("INSERT INTO viva_meeting_publications (viva_schedule_id, transaction_id, status) VALUES (61, 'test-transaction-id', 'NOT_PUBLISHED');");
        const schedule = await db.query('SELECT id, outlook_event_id, status FROM viva_schedules WHERE id = 61');
        const publication = await db.query('SELECT viva_schedule_id, status FROM viva_meeting_publications WHERE viva_schedule_id = 61');
        assert.deepEqual(schedule.rows[0], { id: 61, outlook_event_id: 'legacy-event', status: 'PUBLISHED' });
        assert.deepEqual(publication.rows[0], { viva_schedule_id: 61, status: 'NOT_PUBLISHED' });
    } finally {
        await db.close();
    }
});
