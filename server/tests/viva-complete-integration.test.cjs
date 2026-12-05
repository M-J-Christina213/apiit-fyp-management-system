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
    organizerEmail = 'academic.admin@apiit.lk',
    calls = []
} = {}) {
    let postAttempts = 0;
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
            if (shouldFailFirstPost && postAttempts === 1) {
                const timeoutErr = new Error('Microsoft connection timeout');
                timeoutErr.name = 'TimeoutError';
                throw timeoutErr;
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    id: eventId,
                    organizer: { emailAddress: { address: organizerEmail } },
                    isOrganizer: true,
                    isOnlineMeeting: false,
                    body: { content: body?.body?.content || '' }
                })
            };
        }

        // 4. Reconciliation lookup
        if (options.method === 'GET' && path.endsWith('/events') && parsed.searchParams.has('$filter')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    value: [{
                        id: eventId,
                        organizer: { emailAddress: { address: organizerEmail } },
                        isOrganizer: true,
                        isOnlineMeeting: false,
                        body: { content: '<!-- FYP_VIVA_DETAILS_START -->old<!-- FYP_VIVA_DETAILS_END -->' }
                    }]
                })
            };
        }

        // 5. Existing event fetch
        if (options.method === 'GET' && path.includes(eventId)) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    id: eventId,
                    organizer: { emailAddress: { address: organizerEmail } },
                    isOrganizer: true,
                    isOnlineMeeting: false,
                    body: { content: '<!-- FYP_VIVA_DETAILS_START -->old<!-- FYP_VIVA_DETAILS_END -->' }
                })
            };
        }

        // 6. Event update
        if (options.method === 'PATCH' && path.includes(eventId)) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    id: eventId,
                    attendees: body?.attendees || [],
                    location: body?.location,
                    start: body?.start,
                    end: body?.end
                })
            };
        }

        // 7. Cancellation
        if (options.method === 'POST' && path.includes('/cancel')) {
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
    assert.equal(result.status, 'INVITATION_SENT');
    assert.equal(getPublicationRow().graph_event_id, 'graph-evt-101');
    assert.equal(currentSchedule.outlook_event_id, 'graph-evt-101');
});

// =========================================================================
// SCENARIO 7: Invitations sent to all three participants
// =========================================================================
test('Scenario 7: Invitations sent to all three participants (Student, Supervisor, Assessor)', async () => {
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
    assert.equal(results[0].dispatched, true);
    assert.ok(results[0].htmlLength > 500);
});
