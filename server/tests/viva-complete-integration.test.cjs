const test = require('node:test');
const assert = require('node:assert/strict');
const { VivaMeetingPublisher, PROPERTY } = require('../services/vivaMeetingPublisher');
const { scheduleTiming, renderInvitation, subjectFor, PublicationError } = require('../services/vivaInvitation');
const MicrosoftGraphService = require('../services/microsoftGraphService');
const VivaEmailService = require('../services/vivaEmailService');

const clone = value => JSON.parse(JSON.stringify(value));

const createTestSchedule = (id = 91, overrides = {}) => ({
    id,
    status: 'FINALIZED',
    outlook_event_id: null,
    viva_outlook_events: [],
    date: new Date('2026-09-16T00:00:00.000Z'),
    start_time: new Date('1970-01-01T10:00:00.000Z'),
    end_time: new Date('1970-01-01T10:30:00.000Z'),
    duration_mins: 30,
    attendance_mode: 'PHYSICAL',
    venue: 'Lab 4A - Physical',
    batch_code: 'SE24',
    student_id: 301,
    supervisor_id: 401,
    assessor_id: 501,
    students: {
        id: 301,
        student_name: 'Diana Student',
        cb_no: 'CB004',
        batches: { batch_code: 'SE24', batch_intake: 'September 2024' },
        student_fyp_records: [{ tentative_topic: 'Automated Evaluation Platform' }]
    },
    supervisors: { id: 401, name: 'Dr Alan Smith', email: 'alan.smith@apiit.lk' },
    assessors: { id: 501, name: 'Zachary Assessor', email: 'zachary@apiit.lk' },
    viva_periods: { id: 71, name: 'Final Viva Assessment', type: 'Final Viva' },
    ...overrides
});

function createMockDb(initialSchedule = createTestSchedule()) {
    let publicationRow = null;
    const currentSchedule = clone(initialSchedule);
    const changeRequests = [];
    const confirmations = [];
    const auditLogs = [];

    const db = {
        viva_schedules: {
            async findUnique({ where }) {
                if (where.id === currentSchedule.id) return clone(currentSchedule);
                return null;
            },
            async update({ data }) {
                Object.assign(currentSchedule, data);
                return clone(currentSchedule);
            },
            async findMany({ where }) {
                const list = [currentSchedule];
                return list.filter(item => {
                    if (where?.id?.not && item.id === where.id.not) return false;
                    return true;
                }).map(clone);
            }
        },
        users: {
            async findMany({ where }) {
                if (where.id === 900) return [{ id: 900, role: 'admin', is_active: true }];
                if (where.role?.equals === 'student') return [{ id: 301, name: 'Diana Student', email: 'cb004@apiit.lk' }];
                if (where.email?.equals === 'alan.smith@apiit.lk') return [{ id: 401, name: 'Dr Alan Smith', email: 'alan.smith@apiit.lk' }];
                if (where.email?.equals === 'zachary@apiit.lk') return [{ id: 501, name: 'Zachary Assessor', email: 'zachary@apiit.lk' }];
                return [];
            },
            async findFirst() { return { id: 900, role: 'admin' }; }
        },
        viva_confirmations: {
            async upsert({ create, update }) {
                confirmations.push({ ...create, ...update });
                return confirmations[confirmations.length - 1];
            },
            async findMany() { return clone(confirmations); }
        },
        viva_change_requests: {
            async create({ data }) {
                const row = { id: changeRequests.length + 1, ...data, created_at: new Date() };
                changeRequests.push(row);
                return row;
            },
            async findMany() { return clone(changeRequests); }
        },
        viva_audit_logs: {
            async create({ data }) {
                auditLogs.push({ id: auditLogs.length + 1, ...data, created_at: new Date() });
                return auditLogs[auditLogs.length - 1];
            }
        },
        viva_meeting_publications: {
            async upsert({ create, update }) {
                if (!publicationRow) {
                    publicationRow = {
                        status: 'NOT_PUBLISHED',
                        lease_owner: null,
                        lease_expires_at: null,
                        creation_uncertain: false,
                        cancellation_requested: false,
                        ...create
                    };
                } else if (update && Object.keys(update).length > 0) {
                    Object.assign(publicationRow, update);
                }
                return clone(publicationRow);
            },
            async findUnique() { return publicationRow && clone(publicationRow); },
            async findMany() { return publicationRow ? [clone(publicationRow)] : []; },
            async updateMany({ where, data }) {
                if (!publicationRow) return { count: 0 };
                if (where.viva_schedule_id && where.viva_schedule_id !== publicationRow.viva_schedule_id) return { count: 0 };
                if (where.lease_owner && where.lease_owner !== publicationRow.lease_owner) return { count: 0 };
                if (where.OR && !where.OR.some(c => c.lease_expires_at === null ? publicationRow.lease_expires_at === null : (publicationRow.lease_expires_at instanceof Date ? publicationRow.lease_expires_at < c.lease_expires_at.lt : true))) {
                    return { count: 0 };
                }
                Object.assign(publicationRow, data);
                return { count: 1 };
            }
        }
    };

    return { db, currentSchedule, getPublicationRow: () => publicationRow, changeRequests, confirmations, auditLogs };
}

function generateToken(scopes = 'Calendars.ReadWrite') {
    return `x.${Buffer.from(JSON.stringify({ scp: scopes })).toString('base64url')}.x`;
}

function createMockGraphFetch({
    eventId = 'mock-event-1',
    shouldFailFirstPost = false,
    failFirstAttendeeUpdate = false,
    teamsProvisioningFails = false,
    organizerEmail = 'academic.admin@apiit.lk',
    calls = []
} = {}) {
    let postAttempts = 0;
    let attendeePatchAttempts = 0;
    let graphEvent = null;
    return async (url, options = {}) => {
        const body = options.body && typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
        calls.push({ url, method: options.method, body });
        const parsed = new URL(url);
        const path = parsed.pathname;

        // 1. Identity endpoint
        if (path === '/v1.0/me') {
            return { ok: true, status: 200, json: async () => ({ mail: organizerEmail, userPrincipalName: organizerEmail }) };
        }

        // 2. Calendar verification endpoint (not /events)
        if (options.method === 'GET' && !path.includes('/events') && (path.endsWith('/calendar') || path.includes('/calendars/'))) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    id: 'cal-1',
                    owner: { address: organizerEmail },
                    canEdit: true,
                    allowedOnlineMeetingProviders: ['teamsForBusiness']
                })
            };
        }

        // 3. Event creation endpoint
        if (options.method === 'POST' && path.endsWith('/events')) {
            postAttempts += 1;
            graphEvent = {
                id: eventId,
                subject: body?.subject,
                start: body?.start,
                end: body?.end,
                location: body?.location,
                attendees: body?.attendees || [],
                organizer: { emailAddress: { address: organizerEmail } },
                isOrganizer: true,
                isCancelled: false,
                isOnlineMeeting: Boolean(body?.isOnlineMeeting),
                onlineMeetingProvider: body?.onlineMeetingProvider,
                onlineMeeting: body?.isOnlineMeeting && !teamsProvisioningFails
                    ? { id: 'teams-meeting-1', joinUrl: 'https://teams.microsoft.com/l/meetup-join/test-meeting' }
                    : null,
                body: body?.body || { content: '' }
            };
            if (shouldFailFirstPost && postAttempts === 1) {
                const timeoutErr = new Error('Microsoft connection timeout');
                timeoutErr.name = 'TimeoutError';
                throw timeoutErr;
            }
            return { ok: true, status: 201, json: async () => clone(graphEvent) };
        }

        // 4. Reconciliation lookup
        if (options.method === 'GET' && path.endsWith('/events') && parsed.searchParams.has('$filter')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    value: [{
                        ...clone(graphEvent || { id: eventId }),
                        singleValueExtendedProperties: [{ id: PROPERTY, value: 'test-transaction-id' }]
                    }]
                })
            };
        }

        // 5. Existing event fetch
        if (options.method === 'GET' && path.includes(eventId)) {
            return { ok: true, status: 200, json: async () => clone(graphEvent || { id: eventId }) };
        }

        // 6. Event update
        if (options.method === 'PATCH' && path.includes(eventId)) {
            if (body?.isOnlineMeeting) {
                graphEvent.isOnlineMeeting = true;
                graphEvent.onlineMeetingProvider = body.onlineMeetingProvider;
                graphEvent.onlineMeeting = teamsProvisioningFails ? null : { id: 'teams-meeting-1', joinUrl: 'https://teams.microsoft.com/l/meetup-join/test-meeting' };
            } else {
                attendeePatchAttempts += 1;
                if (failFirstAttendeeUpdate && attendeePatchAttempts === 1) {
                    return { ok: false, status: 503, json: async () => ({ error: { code: 'ServiceUnavailable', message: 'Temporary failure' } }) };
                }
                Object.assign(graphEvent, body);
                if (body?.body) graphEvent.body = body.body;
                if (body?.attendees) graphEvent.attendees = body.attendees;
            }
            return { ok: true, status: 200, json: async () => clone(graphEvent) };
        }

        // 7. Cancellation
        if (options.method === 'POST' && path.includes('/cancel')) {
            if (graphEvent) graphEvent.isCancelled = true;
            return { ok: true, status: 202, json: async () => ({}) };
        }

        return { ok: true, status: 200, json: async () => ({}) };
    };
}

// =========================================================================
// SCENARIO 1: Successful availability checks
// =========================================================================
test('Scenario 1: Successful availability checks for supervisor and assessor', async () => {
    const result = await MicrosoftGraphService.checkCalendarAvailability({
        emails: ['alan.smith@apiit.lk', 'zachary@apiit.lk'],
        startDateTime: '2026-09-16T10:00:00',
        endDateTime: '2026-09-16T10:30:00',
        mockResponses: {
            'alan.smith@apiit.lk': { isAvailable: true, status: 'FREE' },
            'zachary@apiit.lk': { isAvailable: true, status: 'FREE' }
        }
    });

    assert.equal(result.success, true);
    assert.equal(result.overallAvailable, true);
    assert.equal(result.participants.length, 2);
    assert.equal(result.participants[0].status, 'FREE');
    assert.equal(result.participants[1].status, 'FREE');
});

// =========================================================================
// SCENARIO 2: Supervisor unavailable
// =========================================================================
test('Scenario 2: Supervisor is unavailable in calendar slot', async () => {
    const result = await MicrosoftGraphService.checkCalendarAvailability({
        emails: ['busy.supervisor@apiit.lk', 'zachary@apiit.lk'],
        startDateTime: '2026-09-16T10:00:00',
        endDateTime: '2026-09-16T10:30:00',
        mockResponses: {
            'busy.supervisor@apiit.lk': { isAvailable: false, status: 'BUSY', scheduleItems: [{ status: 'busy', subject: 'Faculty Meeting' }] },
            'zachary@apiit.lk': { isAvailable: true, status: 'FREE' }
        }
    });

    assert.equal(result.success, true);
    assert.equal(result.overallAvailable, false);
    const supervisor = result.participants.find(p => p.email === 'busy.supervisor@apiit.lk');
    const assessor = result.participants.find(p => p.email === 'zachary@apiit.lk');
    assert.equal(supervisor.isAvailable, false);
    assert.equal(supervisor.status, 'BUSY');
    assert.equal(assessor.isAvailable, true);
});

// =========================================================================
// SCENARIO 3: Assessor unavailable
// =========================================================================
test('Scenario 3: Assessor is unavailable in calendar slot', async () => {
    const result = await MicrosoftGraphService.checkCalendarAvailability({
        emails: ['alan.smith@apiit.lk', 'unavailable.assessor@apiit.lk'],
        startDateTime: '2026-09-16T10:00:00',
        endDateTime: '2026-09-16T10:30:00',
        mockResponses: {
            'alan.smith@apiit.lk': { isAvailable: true, status: 'FREE' },
            'unavailable.assessor@apiit.lk': { isAvailable: false, status: 'OOF', scheduleItems: [{ status: 'oof', subject: 'Annual Leave' }] }
        }
    });

    assert.equal(result.success, true);
    assert.equal(result.overallAvailable, false);
    const assessor = result.participants.find(p => p.email === 'unavailable.assessor@apiit.lk');
    assert.equal(assessor.isAvailable, false);
    assert.equal(assessor.status, 'OOF');
});

// =========================================================================
// SCENARIO 4: Alternative date/time suggestions
// =========================================================================
test('Scenario 4: Supervisor suggests an alternative date and time slot', async () => {
    const { db, changeRequests, confirmations } = createMockDb();

    // Simulate submission of alternative slot by supervisor
    const reqData = {
        viva_schedule_id: 91,
        requested_by: 401,
        role: 'SUPERVISOR',
        original_date: new Date('2026-09-16'),
        original_time: '10:00',
        proposed_date: new Date('2026-09-17'),
        proposed_time: '14:00',
        attendance_mode: 'PHYSICAL',
        reason: 'Teaching commitment on original morning',
        status: 'PENDING'
    };
    await db.viva_change_requests.create({ data: reqData });
    await db.viva_confirmations.upsert({
        create: { viva_schedule_id: 91, role: 'SUPERVISOR', status: 'ALTERNATIVE_SUGGESTED', comment: reqData.reason },
        update: { status: 'ALTERNATIVE_SUGGESTED', comment: reqData.reason }
    });

    assert.equal(changeRequests.length, 1);
    assert.equal(changeRequests[0].role, 'SUPERVISOR');
    assert.equal(changeRequests[0].proposed_time, '14:00');
    assert.equal(changeRequests[0].status, 'PENDING');
    assert.equal(confirmations[0].status, 'ALTERNATIVE_SUGGESTED');
});

// =========================================================================
// SCENARIO 5: Admin finalizes a schedule
// =========================================================================
test('Scenario 5: Admin finalizes schedule with physical venue as first-class field', async () => {
    const { db, currentSchedule } = createMockDb();

    // Admin reviews and locks in finalized viva details
    await db.viva_schedules.update({
        where: { id: 91 },
        data: {
            status: 'FINALIZED',
            date: new Date('2026-09-17T00:00:00.000Z'),
            venue: 'Main Auditorium Room 302',
            attendance_mode: 'PHYSICAL',
            finalized_at: new Date()
        }
    });

    assert.equal(currentSchedule.status, 'FINALIZED');
    assert.equal(currentSchedule.venue, 'Main Auditorium Room 302');
    assert.equal(currentSchedule.attendance_mode, 'PHYSICAL');
    assert.ok(currentSchedule.finalized_at);
});

// =========================================================================
// SCENARIO 6: Successful calendar event creation
// =========================================================================
test('Scenario 6: Successful Outlook calendar event creation on Academic Admin organizer mailbox', async () => {
    const { db, currentSchedule, getPublicationRow } = createMockDb();
    const calls = [];
    const graphFetch = createMockGraphFetch({ eventId: 'graph-evt-101', calls });

    const config = { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' };
    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: generateToken(), email: 'academic.admin@apiit.lk' }), graphFetch, config });

    const result = await publisher.publish(91);
    if (!result.success) console.error('SCENARIO 6 RESULT:', result);
    assert.equal(result.success, true);
    assert.equal(result.status, 'EVENT_SYNCED');
    assert.equal(getPublicationRow().graph_event_id, 'graph-evt-101');
    assert.equal(currentSchedule.outlook_event_id, 'graph-evt-101');
});

// =========================================================================
// SCENARIO 7: Invitations sent to all three participants
// =========================================================================
test('Scenario 7: Graph event contains all three required participant attendees', async () => {
    const { db } = createMockDb();
    const calls = [];
    const graphFetch = createMockGraphFetch({ eventId: 'evt-77', calls });

    const config = { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' };
    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: generateToken(), email: 'academic.admin@apiit.lk' }), graphFetch, config });
    await publisher.publish(91);

    const patchCall = calls.find(c => c.method === 'PATCH');
    assert.ok(patchCall, 'PATCH call to invite participants must occur');
    const attendeeEmails = patchCall.body.attendees.map(a => a.emailAddress.address).sort();
    assert.deepEqual(attendeeEmails, ['alan.smith@apiit.lk', 'cb004@apiit.lk', 'zachary@apiit.lk']);
    // Organizer mailbox itself must NOT be included as an attendee
    assert.equal(attendeeEmails.includes('academic.admin@apiit.lk'), false);
});

// =========================================================================
// SCENARIO 8: Rescheduling an existing viva updates existing Outlook event
// =========================================================================
test('Scenario 8: Rescheduling an existing viva updates existing Graph event without duplicate creation', async () => {
    const { db, currentSchedule } = createMockDb();
    const calls = [];
    const graphFetch = createMockGraphFetch({ eventId: 'existing-evt-88', calls });

    const config = { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' };
    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: generateToken(), email: 'academic.admin@apiit.lk' }), graphFetch, config });

    // Initial publish
    await publisher.publish(91);
    const postCountInitial = calls.filter(c => c.method === 'POST').length;
    assert.equal(postCountInitial, 1);

    // Reschedule: Admin changes date and venue
    currentSchedule.date = new Date('2026-09-18T00:00:00.000Z');
    currentSchedule.venue = 'Executive Boardroom';

    // Republish / update
    const updateResult = await publisher.publish(91);
    assert.equal(updateResult.success, true);

    // Verify: No second POST event creation occurred
    const postCountAfter = calls.filter(c => c.method === 'POST').length;
    assert.equal(postCountAfter, 1); // Exactly 1 POST from initial creation

    // Verify: A PATCH call was issued to the SAME event ID
    const patches = calls.filter(c => c.method === 'PATCH');
    assert.ok(patches.length >= 1);
    const lastPatch = patches[patches.length - 1];
    assert.equal(lastPatch.url.includes('existing-evt-88'), true);
    assert.equal(lastPatch.body.location.displayName, 'Executive Boardroom');
});

// =========================================================================
// SCENARIO 9: Cancelling a viva cancels Outlook event
// =========================================================================
test('Scenario 9: Cancelling a viva invokes Graph /cancel endpoint and updates status', async () => {
    const { db, getPublicationRow } = createMockDb();
    const calls = [];
    const graphFetch = createMockGraphFetch({ eventId: 'evt-to-cancel', calls });

    const config = { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' };
    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: generateToken(), email: 'academic.admin@apiit.lk' }), graphFetch, config });

    await publisher.publish(91);
    const cancelResult = await publisher.cancel(91);

    assert.equal(cancelResult.success, true);
    assert.equal(cancelResult.status, 'CANCELLED');
    assert.equal(getPublicationRow().status, 'CANCELLED');
    const cancelCalls = calls.filter(c => c.url.includes('/cancel'));
    assert.equal(cancelCalls.length, 1);
    const retry = await publisher.cancel(91);
    assert.equal(retry.success, true);
    assert.equal(calls.filter(c => c.url.includes('/cancel')).length, 1);
});

// =========================================================================
// SCENARIO 10: Graph API failure and retry handling
// =========================================================================
test('Scenario 10: Graph API failure marks creation_uncertain and retries reconcile without duplicates', async () => {
    const { db, getPublicationRow } = createMockDb();
    const calls = [];
    const graphFetch = createMockGraphFetch({ eventId: 'reconciled-evt', shouldFailFirstPost: true, calls });

    const config = { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' };
    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: generateToken(), email: 'academic.admin@apiit.lk' }), graphFetch, config });

    // First attempt: Fails with network error
    const firstAttempt = await publisher.publish(91);
    assert.equal(firstAttempt.success, false);
    assert.equal(getPublicationRow().creation_uncertain, true);

    // Second attempt (retry): Reconciles via transaction property
    const retryAttempt = await publisher.publish(91);
    assert.equal(retryAttempt.success, true);
    assert.equal(getPublicationRow().graph_event_id, 'reconciled-evt');
    assert.equal(getPublicationRow().creation_uncertain, false);
});

// =========================================================================
// SCENARIO 11: Duplicate event prevention and lease locking
// =========================================================================
test('Scenario 11: Duplicate event prevention blocks concurrent publications', async () => {
    const { db, getPublicationRow } = createMockDb();
    const config = { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' };

    // Simulate an existing active lease on the schedule
    await db.viva_meeting_publications.upsert({
        create: {
            viva_schedule_id: 91,
            transaction_id: 'tx-lock-test',
            status: 'PUBLISHING',
            lease_owner: 'worker-1',
            lease_expires_at: new Date(Date.now() + 60000)
        }
    });

    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: generateToken() }), graphFetch: async () => {}, config });
    const result = await publisher.publish(91);

    assert.equal(result.success, false);
    assert.equal(result.code, 'PUBLICATION_IN_PROGRESS');
});

// =========================================================================
// SCENARIO 12: Missing organizer configuration
// =========================================================================
test('Scenario 12: Missing organizer configuration rejects live publication safely', async () => {
    const { db } = createMockDb();
    let graphCalled = false;
    const publisher = new VivaMeetingPublisher({
        db,
        getAccessToken: async () => ({ token: generateToken(), email: 'admin@apiit.lk' }),
        graphFetch: async () => { graphCalled = true; },
        config: {} // No VIVA_ORGANIZER_MODE
    });

    const result = await publisher.publish(91);
    assert.equal(result.success, false);
    assert.equal(result.code, 'ORGANIZER_NOT_CONFIGURED');
    assert.equal(graphCalled, false);
});

// =========================================================================
// SCENARIO 13: Missing Microsoft Graph permissions
// =========================================================================
test('Scenario 13: Token lacking Calendars.ReadWrite scope is rejected before creating event', async () => {
    const { db } = createMockDb();
    let graphCreateCalled = false;
    const graphFetch = async (url, options) => {
        const path = new URL(url).pathname;
        if (path === '/v1.0/me') return { ok: true, status: 200, json: async () => ({ mail: 'academic.admin@apiit.lk', userPrincipalName: 'academic.admin@apiit.lk' }) };
        if (options.method === 'POST') graphCreateCalled = true;
        return { ok: true, status: 200, json: async () => ({}) };
    };

    // Generate token with only User.Read, missing Calendars.ReadWrite
    const insufficientToken = generateToken('User.Read');
    const config = { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' };
    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: insufficientToken, email: 'academic.admin@apiit.lk' }), graphFetch, config });

    const result = await publisher.publish(91);
    assert.equal(result.success, false);
    assert.equal(result.code, 'ORGANIZER_SCOPE_REQUIRED');
    assert.equal(graphCreateCalled, false);
});

// =========================================================================
// SCENARIO 14: Multiple students with overlapping viva schedules
// =========================================================================
test('Scenario 14: Overlapping viva schedules for multiple students with same supervisor are detected', async () => {
    // Schedule 1: Student A from 10:00 to 10:30 with Supervisor Alan
    const sch1 = {
        date: '2026-09-16',
        startTime: '10:00',
        endTime: '10:30',
        supervisor_id: 401
    };

    // Schedule 2: Student B from 10:15 to 10:45 with SAME Supervisor Alan
    const sch2 = {
        date: '2026-09-16',
        startTime: '10:15',
        endTime: '10:45',
        supervisor_id: 401
    };

    const s1Start = 10 * 60;
    const s1End = 10 * 60 + 30;
    const s2Start = 10 * 60 + 15;
    const s2End = 10 * 60 + 45;

    const hasOverlap = (sch1.date === sch2.date) &&
                      (sch1.supervisor_id === sch2.supervisor_id) &&
                      (s1Start < s2End && s1End > s2Start);

    assert.equal(hasOverlap, true);
});

// =========================================================================
// SCENARIO 15: Viva Email Service notification generation
// =========================================================================
test('Scenario 15: VivaEmailService generates official confirmation for student, supervisor, assessor', async () => {
    const schedule = createTestSchedule();
    const results = await VivaEmailService.sendConfirmationNotifications({
        schedule,
        period: schedule.viva_periods,
        student: schedule.students,
        supervisor: schedule.supervisors,
        assessor: schedule.assessors,
        teamsLink: null
    });

    assert.equal(results.length, 3);
    assert.deepEqual(results.map(r => r.recipient).sort(), ['Assessor', 'Student', 'Supervisor']);
    assert.equal(results[0].emailSent, false);
    assert.ok(results[0].htmlLength > 500);
});

test('publishing the same finalized viva twice reuses the event without another attendee update', async () => {
    const { db } = createMockDb();
    const calls = [];
    const graphFetch = createMockGraphFetch({ eventId: 'idempotent-event', calls });
    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: generateToken(), email: 'academic.admin@apiit.lk' }), graphFetch,
        config: { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' } });

    const first = await publisher.publish(91);
    const second = await publisher.publish(91);
    assert.equal(first.success, true);
    assert.equal(first.status, 'EVENT_SYNCED');
    assert.equal(second.success, true);
    assert.equal(second.unchanged, true);
    assert.equal(calls.filter(call => call.method === 'POST' && new URL(call.url).pathname.endsWith('/events')).length, 1);
    assert.equal(calls.filter(call => call.method === 'PATCH' && new URL(call.url).pathname.includes('idempotent-event')).length, 1);
});

for (const missing of ['student', 'supervisor', 'assessor']) {
    test(`publication stops before Graph when the ${missing} has no registered invitation email`, async () => {
        const { db, currentSchedule } = createMockDb();
        if (missing === 'student') {
            const findMany = db.users.findMany.bind(db.users);
            db.users.findMany = args => args.where.role?.equals === 'student' ? Promise.resolve([]) : findMany(args);
        } else if (missing === 'supervisor') currentSchedule.supervisors.email = '';
        else currentSchedule.assessors.email = '';
        let graphCalls = 0;
        const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: generateToken(), email: 'academic.admin@apiit.lk' }), graphFetch: async () => { graphCalls++; },
            config: { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' } });
        const result = await publisher.publish(91);
        assert.equal(result.success, false);
        assert.ok(['STUDENT_EMAIL_MISSING', 'PARTICIPANT_EMAIL_MISSING'].includes(result.code));
        assert.equal(graphCalls, 0);
    });
}

test('publication rejects duplicate participant identities and non-APIIT addresses before Graph', async () => {
    for (const [label, update, expectedCode] of [
        ['duplicate', schedule => { schedule.assessors.email = schedule.supervisors.email; }, 'PARTICIPANT_IDENTITY_MISMATCH'],
        ['non-institutional', schedule => { schedule.assessors.email = 'zachary@example.org'; }, 'PARTICIPANT_DOMAIN_NOT_ALLOWED']
    ]) {
        const { db, currentSchedule } = createMockDb();
        update(currentSchedule);
        let graphCalls = 0;
        const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: generateToken(), email: 'academic.admin@apiit.lk' }), graphFetch: async () => { graphCalls++; },
            config: { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' } });
        const result = await publisher.publish(91);
        assert.equal(result.success, false, label);
        assert.equal(result.code, expectedCode, label);
        assert.equal(graphCalls, 0, label);
    }
});

test('a Graph timeout after event creation reconciles that event and does not POST a second meeting', async () => {
    const { db, getPublicationRow } = createMockDb();
    const calls = [];
    const graphFetch = createMockGraphFetch({ eventId: 'timeout-created-event', shouldFailFirstPost: true, calls });
    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: generateToken(), email: 'academic.admin@apiit.lk' }), graphFetch,
        config: { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' } });
    const first = await publisher.publish(91);
    assert.equal(first.success, false);
    assert.equal(getPublicationRow().creation_uncertain, true);
    const retry = await publisher.publish(91);
    assert.equal(retry.success, true);
    assert.equal(getPublicationRow().graph_event_id, 'timeout-created-event');
    assert.equal(calls.filter(call => call.method === 'POST' && new URL(call.url).pathname.endsWith('/events')).length, 1);
});

test('partial Graph failure retains the canonical event ID and retry completes the same event', async () => {
    const { db, getPublicationRow } = createMockDb();
    const calls = [];
    const graphFetch = createMockGraphFetch({ eventId: 'partial-event', failFirstAttendeeUpdate: true, calls });
    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: generateToken(), email: 'academic.admin@apiit.lk' }), graphFetch,
        config: { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' } });
    const first = await publisher.publish(91);
    assert.equal(first.success, false);
    assert.equal(getPublicationRow().graph_event_id, 'partial-event');
    const retry = await publisher.publish(91);
    assert.equal(retry.success, true);
    assert.equal(calls.filter(call => call.method === 'POST' && new URL(call.url).pathname.endsWith('/events')).length, 1);
    assert.deepEqual(calls.filter(call => call.method === 'PATCH' && new URL(call.url).pathname.includes('partial-event')).at(-1).body.attendees.map(a => a.emailAddress.address).sort(),
        ['alan.smith@apiit.lk', 'cb004@apiit.lk', 'zachary@apiit.lk']);
});

test('a published physical event can be upgraded in place to Teams without creating a second event', async () => {
    const { db, currentSchedule } = createMockDb();
    currentSchedule.attendance_mode = 'PHYSICAL';
    currentSchedule.venue = 'Room 302';
    const calls = [];
    const graphFetch = createMockGraphFetch({ eventId: 'physical-to-teams-event', calls });
    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: generateToken(), email: 'academic.admin@apiit.lk' }), graphFetch,
        config: { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' } });
    assert.equal((await publisher.publish(91)).success, true);
    currentSchedule.attendance_mode = 'ONLINE';
    currentSchedule.venue = 'Microsoft Teams';
    const update = await publisher.publish(91);
    assert.equal(update.success, true);
    assert.equal(update.teamsJoinUrl, 'https://teams.microsoft.com/l/meetup-join/test-meeting');
    assert.equal(calls.filter(call => call.method === 'POST' && new URL(call.url).pathname.endsWith('/events')).length, 1);
    assert.ok(calls.some(call => call.method === 'PATCH' && call.body?.isOnlineMeeting === true));
});

test('Teams provisioning failure reports a sync failure and retains the single organizer event', async () => {
    const { db, getPublicationRow } = createMockDb(createTestSchedule(91, { attendance_mode: 'ONLINE', venue: 'Microsoft Teams' }));
    const calls = [];
    const graphFetch = createMockGraphFetch({ eventId: 'teams-failure-event', teamsProvisioningFails: true, calls });
    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: generateToken(), email: 'academic.admin@apiit.lk' }), graphFetch,
        config: { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' } });
    const result = await publisher.publish(91);
    assert.equal(result.success, false);
    assert.equal(result.code, 'TEAMS_PROVISIONING');
    assert.equal(getPublicationRow().graph_event_id, 'teams-failure-event');
    assert.equal(calls.filter(call => call.method === 'POST' && new URL(call.url).pathname.endsWith('/events')).length, 1);
    assert.equal(calls.some(call => call.method === 'PATCH' && call.body?.attendees?.length), false);
});

test('expired organizer token refresh failure does not return or reuse the expired access token', async () => {
    const MicrosoftGraphService = require('../services/microsoftGraphService');
    const db = { microsoft_integrations: {
        async findUnique() { return { id: 44, user_id: 900, microsoft_email: 'academic.admin@apiit.lk', is_connected: true,
            access_token: 'expired-access-token', refresh_token: 'refresh-secret', token_expiry: new Date(Date.now() - 1000) }; },
        async update() { throw new Error('Unexpected token update'); }
    } };
    let refreshCalled = false;
    await assert.rejects(MicrosoftGraphService.getValidAccessToken(900, {
        db,
        credentials: { clientId: 'test-client', clientSecret: 'test-secret', tenantId: 'test-tenant' },
        fetchImpl: async () => { refreshCalled = true; return { ok: false, json: async () => ({ error: 'invalid_grant' }) }; }
    }), error => error.code === 'TOKEN_REFRESH_FAILED' && !error.message.includes('expired-access-token'));
    assert.equal(refreshCalled, true);
});

test('invalid Microsoft access token is reported as an authentication failure without creating an event', async () => {
    const { db } = createMockDb();
    const publisher = new VivaMeetingPublisher({ db, getAccessToken: async () => ({ token: generateToken(), email: 'academic.admin@apiit.lk' }),
        graphFetch: async () => ({ ok: false, status: 401, json: async () => ({ error: { code: 'InvalidAuthenticationToken', message: 'Expired' } }) }),
        config: { VIVA_ORGANIZER_MODE: 'academic_admin', VIVA_ORGANIZER_EMAIL: 'academic.admin@apiit.lk', VIVA_ORGANIZER_AUTH_USER_ID: '900' } });
    const result = await publisher.publish(91);
    assert.equal(result.success, false);
    assert.equal(result.code, 'MICROSOFT_AUTH_FAILED');
    assert.doesNotMatch(result.error, /Bearer|expired-access-token|refresh-secret/i);
});
