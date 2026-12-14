# Viva Outlook calendar publishing setup

The application publishes one canonical event in the configured Academic Admin organizer calendar. It adds the student, assigned supervisor, and assigned assessor as three distinct required attendees. Microsoft Graph calendar events generate native Outlook meeting invitations; the application does not use ordinary email or `Mail.Send` as a substitute.

The application reports `EVENT_SYNCED` only after it reads the canonical event back from Graph and confirms the requested details and attendees. That confirms Microsoft Graph stored the event state. It does **not** prove email delivery, calendar synchronization on every client, or participant acceptance. Outlook attendee responses are stored separately when Graph returns them.

## Application environment variables

Configure these on the backend only. Do not put secrets or Microsoft tokens in Vite/client environment variables.

```dotenv
DATABASE_URL=postgresql://...
AZURE_CLIENT_ID=<Entra application client id>
AZURE_CLIENT_SECRET=<Entra application client secret>
AZURE_TENANT_ID=<APIIT Entra tenant id>
MICROSOFT_REDIRECT_URI=http://localhost:5000/api/viva/microsoft/callback
VIVA_ORGANIZER_MODE=academic_admin
VIVA_ORGANIZER_EMAIL=<official Academic Admin mailbox>
VIVA_ORGANIZER_AUTH_USER_ID=<active local ADMIN user id that connects Microsoft>
VIVA_ORGANIZER_ACCESS=own
VIVA_ORGANIZER_CALENDAR_ID=
VIVA_ALLOWED_EMAIL_DOMAINS=apiit.lk
```

`VIVA_ORGANIZER_ACCESS` is `own` when the connected account owns the organizer mailbox, or `shared` when it is a delegate. `VIVA_ORGANIZER_CALENDAR_ID` is optional; leave it empty to use the organizer mailbox's default calendar. `VIVA_ALLOWED_EMAIL_DOMAINS` is optional and comma-separated; its default is `apiit.lk`, which also permits subdomains such as `students.apiit.lk`.

The integration also accepts `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, and `MICROSOFT_TENANT_ID` as aliases. `MICROSOFT_SCOPES` is optional. If set, it replaces the default requested scopes, so include every scope needed for the selected ownership mode. Never log or return access/refresh tokens.

## Microsoft 365 administrator configuration

These are tenant and Exchange tasks; the application cannot grant them:

1. Register the backend callback URI exactly as `MICROSOFT_REDIRECT_URI` in the Entra application.
2. Add delegated Microsoft Graph permissions `Calendars.ReadWrite`, `User.Read`, `offline_access`, `openid`, `profile`, and `email`, then grant tenant admin consent. No `Mail.Send` permission is required.
3. For `own`, configure the official Academic Admin account as the organizer and have that account connect using the application's Microsoft connection flow.
4. For `shared`, additionally grant delegated `Calendars.ReadWrite.Shared` and give the configured credential account Exchange editor/delegate access to the official organizer calendar. Set `MICROSOFT_SCOPES` to include `Calendars.ReadWrite.Shared`; changing a Graph URL does not grant mailbox access.
5. For online or hybrid vivas, ensure the organizer mailbox has Exchange Online and Teams enabled, and that its calendar allows the `teamsForBusiness` provider.
6. Set `VIVA_ORGANIZER_AUTH_USER_ID` to an active local `ADMIN` row whose Microsoft connection is the authorized credential account. The publisher checks the connected identity, delegated scope, calendar owner, edit permission, and Teams capability before publishing.

## Database and code setup

The schema uses the existing `viva_schedules`, `microsoft_integrations`, `viva_outlook_events`, and `viva_meeting_publications` structures. Apply `prisma/migrations/20261120090000_canonical_viva_meetings/migration.sql` to environments that do not yet have the additive publication table, then regenerate Prisma Client from `server` using the server's Prisma version. The migration preserves existing schedules and legacy event IDs; legacy events are not automatically adopted or deleted.

Admin finalization calls the existing period publication workflow. The publisher uses one Graph `transactionId`, one application transaction marker, one event ID, and an expiring per-schedule lease. It creates the organizer event, provisions Teams when needed, adds all three required attendees, then reads the event back. A retry reconciles an uncertain create or updates the same Graph event. A reschedule updates that same event; cancellation calls Graph's cancellation endpoint and can be retried.

## Controlled test procedure

Use a non-production schedule and three controlled APIIT test accounts. Automated tests use mocked Graph responses and do not make external calls or send invitations.

1. Confirm the configured organizer mailbox, local Admin user ID, delegated permissions, and Microsoft connection.
2. Create one physical and one online test viva with exactly one registered student, supervisor, and assessor, each using a distinct APIIT email address.
3. Finalize and publish each schedule once. Confirm status `EVENT_SYNCED`, one event ID in `viva_meeting_publications.graph_event_id` and `viva_schedules.outlook_event_id`, and exactly three required attendees in the Graph event.
4. Open the student, supervisor, and assessor test accounts in Outlook and verify each receives the native meeting invitation and can see the meeting. Graph acceptance alone is not evidence of delivery; this participant-side check is required.
5. Publish again and confirm the event ID and attendee list stay the same. Reschedule and verify the existing event changes. Cancel and verify Outlook displays the cancellation and the publication row is `CANCELLED`.
6. For online vivas, verify the Teams join URL in the event and test joining with the controlled accounts.
7. Remove controlled test events deliberately from the approved organizer calendar after the test is complete.

## Status and troubleshooting

- `EVENT_SYNCED`: Graph read-back confirmed the organizer event and all three required attendees. Delivery is not verified.
- `PUBLISHING`: Another worker owns the schedule lease. Wait, refresh, and retry only after it completes.
- `FAILED`: Read `last_error` / `outlook_sync_error`, correct the indicated setup or participant issue, then use the admin retry action. Retries reuse the publication row and canonical Graph event ID.
- `CANCELLED`: Cancellation was accepted by Graph or the event was already absent/cancelled. The event is not automatically recreated.
- `CREATION_RECONCILIATION_REQUIRED`: A create attempt may have reached Microsoft without a confirmed response and the transaction marker could not identify exactly one event. Do not manually create another event; have IT inspect the configured organizer calendar, then retry.
- `TOKEN_REFRESH_UNAVAILABLE` / `TOKEN_REFRESH_FAILED` / `MICROSOFT_AUTH_FAILED`: Reconnect the configured organizer account and confirm refresh-token consent and tenant settings. Access tokens are not returned to the client or written to logs.
- `GRAPH_PERMISSION_DENIED` / organizer access errors: Recheck `Calendars.ReadWrite`, shared permission if used, Exchange editor delegation, organizer identity, and calendar ownership.
- `TEAMS_NOT_AVAILABLE` / `TEAMS_PROVISIONING`: Check the organizer mailbox's Exchange/Teams license and meeting policy. The existing event is retained, and retries reconcile that same event.
- `PARTICIPANT_EMAIL_MISSING`, `PARTICIPANT_AMBIGUOUS`, or `PARTICIPANT_DOMAIN_NOT_ALLOWED`: Correct the registered student account or the assigned supervisor/assessor record. The publisher requires distinct valid institutional email addresses before calling Graph.
- Existing online meetings cannot be switched back to offline by Graph. Microsoft documents that once an event is enabled for online meetings, `isOnlineMeeting` cannot be reset to false; retain the Teams meeting (for example, use hybrid mode) or cancel and create a new physical schedule. See [Microsoft Graph online calendar meeting guidance](https://learn.microsoft.com/en-us/graph/outlook-calendar-online-meetings).

An event synchronization result means Graph accepted and returned the event state. Invitation delivery is not independently verified; attendee response data is reported separately and only represents the responses Graph returned.
