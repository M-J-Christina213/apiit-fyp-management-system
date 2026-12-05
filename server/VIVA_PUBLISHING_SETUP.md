# Viva calendar publishing setup

Live Viva publishing is disabled unless all of the following settings are supplied by IT for the approved **Academic Admin** organizer. No personal Admin, PM, supervisor, assessor, or student account is inferred as a fallback.

```dotenv
VIVA_ORGANIZER_MODE=academic_admin
VIVA_ORGANIZER_EMAIL=official-fyp-scheduling-mailbox@institution.example
VIVA_ORGANIZER_AUTH_USER_ID=<active local Admin user id that connected Microsoft>
# own when that account owns the organizer mailbox; shared only when it is an Exchange delegate
VIVA_ORGANIZER_ACCESS=own
# optional: immutable Graph calendar id when the organizer uses a non-default calendar
VIVA_ORGANIZER_CALENDAR_ID=
```

For an organizer account that owns the official mailbox, IT must grant delegated `Calendars.ReadWrite`, `User.Read`, `offline_access`, `openid`, `profile`, and `email` to the application and have that exact local Admin account reconnect Microsoft after consent.

For a separate credential account accessing the official mailbox, IT must additionally grant delegated `Calendars.ReadWrite.Shared` and Exchange calendar delegate/editor access to the approved organizer calendar. Changing a Graph URL to `/users/{mailbox}` alone is not permission. The app verifies the connected token identity, Graph scopes, the calendar owner, and edit access before it creates an event.

For online vivas, the approved organizer mailbox also needs Exchange Online and Teams enabled with `teamsForBusiness` as an allowed online-meeting provider. The app will otherwise leave the local schedule intact and show the specific setup failure.

After adding the canonical meeting migration and regenerating Prisma Client, make one controlled test with a non-production schedule:

1. Confirm the Academic Admin account connected above is not a personal fallback account.
2. Finalize one physical and one online test viva with valid, distinct student, supervisor, and assessor data.
3. Preview the invitation, then publish once; verify a single event is in the approved organizer calendar and the three participants receive one native invitation.
4. Reschedule it and verify the same Graph event ID is updated; cancel it and verify the organizer cancellation is sent.
5. Remove the test entries deliberately from the approved organizer calendar only after IT confirms the test is complete.
