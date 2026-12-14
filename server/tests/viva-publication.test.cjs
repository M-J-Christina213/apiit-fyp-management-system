const test = require('node:test');
const assert = require('node:assert/strict');
const { VivaMeetingPublisher } = require('../services/vivaMeetingPublisher');
const { scheduleTiming, renderInvitation, subjectFor, PublicationError } = require('../services/vivaInvitation');

const clone = value => JSON.parse(JSON.stringify(value));
const schedule = () => ({
    id: 91, status: 'FINALIZED', outlook_event_id: null, viva_outlook_events: [],
    date: new Date('2026-09-16T00:00:00.000Z'), start_time: new Date('1970-01-01T11:00:00.000Z'), end_time: new Date('1970-01-01T11:30:00.000Z'), duration_mins: 30,
    attendance_mode: 'ONLINE', venue: 'Microsoft Teams', batch_code: 'SE24',
    student_id: 301, supervisor_id: 401, assessor_id: 501,
    students: { id: 301, student_name: 'Diana Student', cb_no: 'CB004', batches: { batch_code: 'SE24', batch_intake: 'September 2024' }, student_fyp_records: [{ tentative_topic: 'Safe <systems>' }] },
    supervisors: { id: 401, name: 'Dr Alan Smith', email: 'alan.smith@apiit.lk' },
    assessors: { id: 501, name: 'Zachary Assessor', email: 'zachary@apiit.lk' },
    viva_periods: { id: 71, name: 'Final Viva', type: 'Final Viva' }
});

function fakeDb() {
    let row = null;
    const current = schedule();
    const db = {
        viva_schedules: {
            async findUnique() { return clone(current); },
            async update({ data }) { Object.assign(current, data); return clone(current); }
        },
        users: {
            async findMany({ where }) {
                if (where.id === 900) return [{ id: 900 }];
                if (where.role) return [{ id: 301, name: 'Diana Student', email: 'cb004@apiit.lk' }];
                if (where.email?.equals === 'alan.smith@apiit.lk') return [{ id: 401, name: 'Dr Alan Smith', email: 'alan.smith@apiit.lk' }];
                if (where.email?.equals === 'zachary@apiit.lk') return [{ id: 501, name: 'Zachary Assessor', email: 'zachary@apiit.lk' }];
                return [];
            }
        },
        viva_meeting_publications: {
            async upsert({ create }) { if (!row) row = { ...create, status: 'NOT_PUBLISHED', lease_owner: null, lease_expires_at: null, creation_uncertain: false, cancellation_requested: false }; return clone(row); },
            async findUnique() { return row && clone(row); },
            async findMany() { return row ? [clone(row)] : []; },
            async updateMany({ where, data }) {
                if (!row || (where.viva_schedule_id && where.viva_schedule_id !== row.viva_schedule_id)) return { count: 0 };
                if (where.lease_owner && where.lease_owner !== row.lease_owner) return { count: 0 };
                if (where.OR && !where.OR.some(condition => condition.lease_expires_at === null ? row.lease_expires_at === null : row.lease_expires_at < condition.lease_expires_at.lt)) return { count: 0 };
                Object.assign(row, data); return { count: 1 };
            }
        }
    };
    return { db, current, getRow: () => row };
}

function token(scopes = 'Calendars.ReadWrite') {
    return `x.${Buffer.from(JSON.stringify({ scp: scopes })).toString('base64url')}.x`;
}

test('converts a Sri Lanka 11:00 viva to the matching UTC Graph time', () => {
    const timing = scheduleTiming(schedule());
    assert.deepEqual(timing.start, { dateTime: '2026-09-16T05:30:00', timeZone: 'UTC' });
    assert.deepEqual(timing.end, { dateTime: '2026-09-16T06:00:00', timeZone: 'UTC' });
});

test('does not allow live publication without the explicit Academic Admin organizer configuration', async () => {
    const { db } = fakeDb();
    let graphCalls = 0;
    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: token(), email: 'academic.admin@apiit.lk' }), graphFetch: async () => { graphCalls += 1; }, config: {} });
    const result = await publisher.publish(91);
    assert.equal(result.success, false);
    assert.equal(result.code, 'ORGANIZER_NOT_CONFIGURED');
    assert.equal(graphCalls, 0);
});

test('creates exactly one organizer-owned meeting and invites the actual three participants once', async () => {
    const { db, current, getRow } = fakeDb();
    const calls = [];
    let storedEvent;
    const graphFetch = async (url, options) => {
        const body = options.body && JSON.parse(options.body);
        calls.push({ url, method: options.method, body });
        const path = new URL(url).pathname;
        let payload = {};
        if (path === '/v1.0/me') payload = { mail: 'academic.admin@apiit.lk', userPrincipalName: 'academic.admin@apiit.lk' };
        else if (path.endsWith('/calendar')) payload = { id: 'calendar-1', owner: { address: 'academic.admin@apiit.lk' }, canEdit: true, allowedOnlineMeetingProviders: ['teamsForBusiness'] };
        else if (options.method === 'POST') {
            storedEvent = { ...body, id: 'event-1', organizer: { emailAddress: { address: 'academic.admin@apiit.lk' } }, isOrganizer: true, isCancelled: false, attendees: [], isOnlineMeeting: true, onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/meeting' } };
            payload = storedEvent;
        }
        else if (options.method === 'GET' && path.includes('/events/event-1')) payload = storedEvent;
        else if (options.method === 'PATCH') {
            Object.assign(storedEvent, body);
            if (body.body) storedEvent.body = body.body;
            payload = storedEvent;
        }
        return { ok: true, status: 200, json: async () => payload };
    };
    const config = { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' };
    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: token(), email: 'academic.admin@apiit.lk' }), graphFetch, config });
    const result = await publisher.publish(91);
    assert.equal(result.success, true);
    assert.equal(result.status, 'EVENT_SYNCED');
    assert.equal(getRow().graph_event_id, 'event-1');
    assert.equal(current.outlook_event_id, 'event-1');
    const creates = calls.filter(c => c.method === 'POST' && c.url.endsWith('/events'));
    assert.equal(creates.length, 1);
    assert.equal(creates[0].url.includes('/users/academic.admin%40apiit.lk/calendars/calendar-1/events'), true);
    assert.equal(calls.some(c => c.url.includes('/me/events')), false);
    assert.deepEqual(creates[0].body.start, { dateTime: '2026-09-16T05:30:00', timeZone: 'UTC' });
    assert.equal(creates[0].body.reminderMinutesBeforeStart, 15);
    const patch = calls.find(c => c.method === 'PATCH');
    assert.deepEqual(patch.body.attendees.map(a => a.emailAddress.address).sort(), ['alan.smith@apiit.lk', 'cb004@apiit.lk', 'zachary@apiit.lk']);
    assert.equal(patch.body.attendees.some(a => a.emailAddress.address === 'academic.admin@apiit.lk'), false);
    assert.match(patch.body.body.content, /Join Microsoft Teams Meeting/);
});

test('keeps physical invitation HTML free of a Teams button and escapes dynamic values', () => {
    const value = schedule(); value.attendance_mode = 'PHYSICAL'; value.venue = 'Room <A>';
    const details = { ...scheduleTiming(value), assessmentName: 'Final Viva', batch: 'SE24', project: '<script>', mode: 'PHYSICAL', venue: 'Room <A>', online: false, stage: 'Final' };
    const people = [{ role: 'Student', name: 'Diana <Student>', email: 'cb004@apiit.lk' }, { role: 'Supervisor', name: 'Dr Alan Smith', email: 'alan.smith@apiit.lk' }, { role: 'Assessor', name: 'Zachary Assessor', email: 'zachary@apiit.lk' }];
    const html = renderInvitation(value, details, people);
    assert.doesNotMatch(html, /Join Microsoft Teams Meeting/);
    assert.match(html, /&lt;script&gt;/);
    assert.doesNotMatch(html, /<script>/);
    assert.equal(subjectFor(value, details, people), 'FYP Final Viva – Diana <Student> (CB004)');
});

test('participant identity mismatch stops publishing before Graph is called', async () => {
    const { db } = fakeDb();
    db.users.findMany = async ({ where }) => where.role ? [{ id: 301, name: 'Diana Student', email: 'cb004@apiit.lk' }] : where.id ? [{ id: 900 }] : [{ id: 401, name: 'Alan Kumar', email: 'alan.smith@apiit.lk' }];
    let calls = 0;
    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: token(), email: 'academic.admin@apiit.lk' }), graphFetch: async () => { calls += 1; }, config: { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' } });
    const result = await publisher.publish(91);
    assert.equal(result.success, false);
    assert.equal(result.code, 'PARTICIPANT_IDENTITY_MISMATCH');
    assert.equal(calls, 0);
});
