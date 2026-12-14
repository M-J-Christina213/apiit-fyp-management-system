const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();
const { parseMicrosoftError } = require("../utils/msErrorHelper");

class MicrosoftGraphService {
    static getCredentials() {
        return {
            clientId: process.env.AZURE_CLIENT_ID || process.env.MICROSOFT_CLIENT_ID || "",
            clientSecret: process.env.AZURE_CLIENT_SECRET || process.env.MICROSOFT_CLIENT_SECRET || "",
            tenantId: process.env.AZURE_TENANT_ID || process.env.MICROSOFT_TENANT_ID || "common",
            redirectUri: process.env.MICROSOFT_REDIRECT_URI || "http://localhost:5000/api/viva/microsoft/callback",
            prompt: process.env.MICROSOFT_PROMPT !== undefined ? process.env.MICROSOFT_PROMPT : "select_account"
        };
    }

    static isConfigured() {
        const { clientId, clientSecret } = this.getCredentials();
        return Boolean(clientId && clientSecret);
    }

    /**
     * Generate OAuth 2.0 authorization URL for Delegated Microsoft Graph permissions
     */
    static getAuthUrl(userId, state = "viva_auth") {
        const { clientId, tenantId, redirectUri, prompt } = this.getCredentials();
        if (!clientId) {
            console.error("[MS-AUTH] Missing credentials: AZURE_CLIENT_ID is not configured.");
            throw new Error("Microsoft OAuth credentials are not configured in environment variables (AZURE_CLIENT_ID / MICROSOFT_CLIENT_ID).");
        }

        // Required Delegated Scopes for Viva Outlook Calendar synchronization:
        // - openid, profile, email: standard identity
        // - offline_access: long-lived refresh tokens for background calendar sync
        // - Calendars.ReadWrite: create, read, update viva calendar events with embedded Teams meetings
        // - User.Read: identify the user's Microsoft 365 profile
        // Note: OnlineMeetings.ReadWrite is not required because Teams meetings embedded in calendar
        // events are automatically provisioned by Graph API via Calendars.ReadWrite.
        const defaultScopes = [
            "openid",
            "profile",
            "email",
            "offline_access",
            "Calendars.ReadWrite",
            ...(process.env.VIVA_ORGANIZER_ACCESS === "shared" ? ["Calendars.ReadWrite.Shared"] : []),
            "User.Read"
        ];

        const scopes = process.env.MICROSOFT_SCOPES
            ? process.env.MICROSOFT_SCOPES.split(",").map(s => s.trim()).join(" ")
            : defaultScopes.join(" ");

        console.log(`[OUTLOOK-INTEGRATION] Connect request initiated for user ID: ${userId}`);
        console.log(`[MS-AUTH] Authentication flow started (Authorization Code Flow)`);
        console.log(`[MS-AUTH] Configuration: Tenant=${tenantId ? tenantId.slice(0, 8) + "..." : "MISSING"} | ClientID=${clientId ? clientId.slice(0, 8) + "..." : "MISSING"} | RedirectURI=${redirectUri}`);
        console.log(`[MS-AUTH] Requested Delegated Scopes: ${scopes}`);
        console.log(`[MS-AUTH] OAuth prompt parameter: ${prompt || "[OMITTED]"}`);

        const combinedState = JSON.stringify({ userId, state });
        const authEndpoint = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/authorize`;
        const params = new URLSearchParams({
            client_id: clientId,
            response_type: "code",
            redirect_uri: redirectUri,
            response_mode: "query",
            scope: scopes,
            state: combinedState
        });

        // Only append prompt if explicitly set to a non-empty, non-unset value
        if (prompt && prompt !== "none" && prompt !== "unset" && prompt.trim() !== "") {
            params.set("prompt", prompt.trim());
        }

        const fullAuthUrl = `${authEndpoint}?${params.toString()}`;
        console.log(`[MS-AUTH] Authorization URL generated successfully`);
        return fullAuthUrl;
    }

    /**
     * Exchange authorization code for access and refresh tokens for a specific user
     */
    static async handleAuthCallback(code, userId) {
        const { clientId, clientSecret, tenantId, redirectUri } = this.getCredentials();

        console.log(`[MS-AUTH] Handling auth callback: initiating token exchange for user ID ${userId}`);
        console.log(`[MS-AUTH] Token Endpoint: https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`);
        console.log(`[MS-AUTH] Redirect URI verification: ${redirectUri}`);

        if (!this.isConfigured()) {
            console.error("[MS-AUTH] Token acquisition failed: Microsoft OAuth credentials are missing from environment.");
            throw new Error("Microsoft OAuth credentials are missing. Real Microsoft connection required.");
        }

        const tokenEndpoint = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`;
        const bodyParams = new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            grant_type: "authorization_code",
            code: code,
            redirect_uri: redirectUri
        });

        const tokenRes = await fetch(tokenEndpoint, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: bodyParams.toString()
        });

        const tokenData = await tokenRes.json();
        const correlationId = tokenRes.headers.get("client-request-id") || tokenData.correlation_id || "N/A";

        if (!tokenRes.ok || tokenData.error) {
            const parsedError = parseMicrosoftError(tokenData.error, tokenData.error_description, correlationId);
            console.error(`[MS-AUTH] Token acquisition failed: HTTP ${tokenRes.status}`);
            console.error(`[MS-AUTH] Microsoft Error Code: ${parsedError.errorCode}`);
            console.error(`[MS-AUTH] Error Summary: ${parsedError.summary}`);
            console.error(`[MS-AUTH] Correlation ID: ${correlationId}`);
            console.error(`[MS-AUTH] Recommended Action: ${parsedError.recommendation}`);
            const err = new Error(parsedError.summary);
            err.errorCode = parsedError.errorCode;
            err.correlationId = correlationId;
            err.details = parsedError;
            throw err;
        }

        console.log(`[MS-AUTH] Token acquisition successful (expires in ${tokenData.expires_in || 3600}s, refresh token present: ${Boolean(tokenData.refresh_token)})`);

        // Get user profile details from Graph API
        console.log(`[MS-GRAPH] Requesting user profile: GET https://graph.microsoft.com/v1.0/me`);
        const meRes = await fetch("https://graph.microsoft.com/v1.0/me", {
            headers: { Authorization: `Bearer ${tokenData.access_token}` }
        });
        const meData = await meRes.json();
        
        if (!meRes.ok || meData.error) {
            console.error(`[MS-GRAPH] Profile request failed: HTTP ${meRes.status} | Code: ${meData.error?.code} | Message: ${meData.error?.message}`);
        } else {
            console.log(`[MS-GRAPH] Profile retrieved successfully (Account domain: ${meData.userPrincipalName ? meData.userPrincipalName.split("@")[1] : "N/A"})`);
        }

        const msEmail = meData.mail || meData.userPrincipalName || null;

        // Verify if account has an available Outlook / Exchange Calendar
        console.log(`[MS-GRAPH] Verifying calendar availability: GET https://graph.microsoft.com/v1.0/me/calendar`);
        let hasCalendar = false;
        let calendarName = "Outlook Calendar";
        try {
            const calRes = await fetch("https://graph.microsoft.com/v1.0/me/calendar", {
                headers: { Authorization: `Bearer ${tokenData.access_token}` }
            });
            const calData = await calRes.json();
            if (calRes.ok && calData.id) {
                hasCalendar = true;
                calendarName = calData.name || "Outlook Calendar";
                console.log(`[MS-GRAPH] Calendar verified successfully: "${calendarName}"`);
            } else {
                console.warn(`[MS-GRAPH] Calendar verification returned HTTP ${calRes.status}: ${calData.error?.code || "No calendar"} - ${calData.error?.message || "Unavailable"}`);
            }
        } catch (calErr) {
            console.warn(`[MS-GRAPH] Calendar check warning: ${calErr.message}`);
        }

        const expiryDate = new Date(Date.now() + (tokenData.expires_in || 3600) * 1000);

        const integration = await prisma.microsoft_integrations.upsert({
            where: { user_id: Number(userId) },
            update: {
                microsoft_email: msEmail,
                access_token: tokenData.access_token,
                refresh_token: tokenData.refresh_token || null,
                token_expiry: expiryDate,
                calendar_name: calendarName,
                is_connected: true
            },
            create: {
                user_id: Number(userId),
                microsoft_email: msEmail,
                access_token: tokenData.access_token,
                refresh_token: tokenData.refresh_token || null,
                token_expiry: expiryDate,
                calendar_name: calendarName,
                is_connected: true
            }
        });

        console.log(`[OUTLOOK-INTEGRATION] Microsoft integration record updated in database for user #${userId}. Has Outlook Calendar: ${hasCalendar}`);

        return {
            success: true,
            hasCalendar,
            message: hasCalendar
                ? "Microsoft account and Outlook Calendar connected successfully."
                : "Microsoft account connected, but this account does not have an available Outlook/Exchange calendar.",
            integration: {
                userId: integration.user_id,
                email: integration.microsoft_email,
                calendarName: integration.calendar_name,
                isConnected: integration.is_connected
            }
        };
    }

    /**
     * Get valid access token for a specific user ID
     */
    static async getValidAccessToken(userId, { db = prisma, fetchImpl = fetch, credentials = null } = {}) {
        if (!userId) return null;

        const integration = await db.microsoft_integrations.findUnique({
            where: { user_id: Number(userId) }
        });

        if (!integration || !integration.is_connected || !integration.access_token) {
            return null;
        }

        // Refresh before expiry so a queued publication does not start with a stale credential.
        const expiry = integration.token_expiry ? new Date(integration.token_expiry).getTime() : 0;
        if (Number.isFinite(expiry) && expiry - Date.now() >= 300000) {
            return { token: integration.access_token, email: integration.microsoft_email };
        }

        // Token expired: attempt refresh
        const { clientId, clientSecret, tenantId } = credentials || this.getCredentials();
        if (!integration.refresh_token) throw Object.assign(new Error('The organizer access token expired and no refresh token is available. Reconnect the configured Microsoft account.'), { code: 'TOKEN_REFRESH_UNAVAILABLE' });
        if (!clientId || !clientSecret) throw Object.assign(new Error('Microsoft OAuth client credentials are missing, so the organizer token cannot be refreshed.'), { code: 'TOKEN_REFRESH_UNAVAILABLE' });

        try {
            const tokenEndpoint = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`;
            const bodyParams = new URLSearchParams({
                client_id: clientId,
                client_secret: clientSecret,
                grant_type: "refresh_token",
                refresh_token: integration.refresh_token
            });

            const refreshRes = await fetchImpl(tokenEndpoint, {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded" },
                body: bodyParams.toString(),
                signal: AbortSignal.timeout(20000)
            });

            let refreshedData;
            try { refreshedData = await refreshRes.json(); }
            catch { throw Object.assign(new Error('Microsoft returned an unreadable token refresh response.'), { code: 'TOKEN_REFRESH_FAILED' }); }
            if (!refreshRes.ok || !refreshedData.access_token) {
                throw Object.assign(new Error('Microsoft rejected the organizer token refresh. Reconnect the configured Microsoft account and retry.'), { code: 'TOKEN_REFRESH_FAILED' });
            }
            {
                const expiryDate = new Date(Date.now() + (refreshedData.expires_in || 3600) * 1000);
                await db.microsoft_integrations.update({
                    where: { id: integration.id },
                    data: {
                        access_token: refreshedData.access_token,
                        refresh_token: refreshedData.refresh_token || integration.refresh_token,
                        token_expiry: expiryDate
                    }
                });
                return { token: refreshedData.access_token, email: integration.microsoft_email };
            }
        } catch (refreshErr) {
            console.error(`[MS-AUTH] Organizer token refresh failed (${refreshErr.code || 'TOKEN_REFRESH_FAILED'}).`);
            if (refreshErr.code) throw refreshErr;
            throw Object.assign(new Error('Microsoft could not refresh the organizer access token. Reconnect the configured Microsoft account and retry.'), { code: 'TOKEN_REFRESH_FAILED' });
        }
    }

    /**
     * Get integration status for a specific user ID
     */
    static async getIntegrationStatus(userId) {
        const configured = this.isConfigured();
        const { clientId, tenantId, redirectUri } = this.getCredentials();
        const adminConsentUrl = clientId && tenantId
            ? `https://login.microsoftonline.com/${tenantId}/v2.0/adminconsent?client_id=${clientId}&scope=https://graph.microsoft.com/Calendars.ReadWrite+https://graph.microsoft.com/User.Read+openid+profile+email+offline_access&redirect_uri=${encodeURIComponent(redirectUri)}`
            : null;

        const diagnostics = {
            tenantId: tenantId || null,
            clientId: clientId || null,
            redirectUri: redirectUri || null,
            requiredScopes: ["Calendars.ReadWrite", "User.Read", "offline_access", "openid", "profile", "email"],
            permissionType: "Delegated",
            adminConsentUrl
        };

        if (!userId) {
            return { configured, isConnected: false, hasOutlookCalendar: false, diagnostics };
        }

        const integration = await prisma.microsoft_integrations.findUnique({
            where: { user_id: Number(userId) }
        });

        if (!integration || !integration.is_connected) {
            return { configured, isConnected: false, hasOutlookCalendar: false, diagnostics };
        }

        let hasOutlookCalendar = false;
        try {
            const auth = await this.getValidAccessToken(userId);
            if (auth?.token) {
                const calRes = await fetch("https://graph.microsoft.com/v1.0/me/calendar", {
                    headers: { Authorization: `Bearer ${auth.token}` }
                });
                if (calRes.ok) {
                    hasOutlookCalendar = true;
                }
            }
        } catch (e) {
            hasOutlookCalendar = false;
        }

        return {
            configured,
            isConnected: Boolean(integration?.is_connected),
            hasOutlookCalendar,
            microsoftEmail: integration?.microsoft_email || null,
            calendarName: integration?.calendar_name || "Outlook Calendar",
            updatedAt: integration?.updated_at || null,
            diagnostics
        };
    }

    /**
     * Disconnect integration for a specific user ID
     */
    static async disconnect(userId) {
        if (!userId) return { success: false };
        await prisma.microsoft_integrations.deleteMany({
            where: { user_id: Number(userId) }
        });
        return { success: true };
    }

    /**
     * Check Outlook calendar availability for an array of participant emails via Microsoft Graph.
     * Uses POST https://graph.microsoft.com/v1.0/me/calendar/getSchedule (or /users/{mailbox}/calendar/getSchedule).
     * If Microsoft Graph is not configured or mock mode is enabled, safely returns simulated availability.
     *
     * @param {Object} params
     * @param {string[]} params.emails - List of participant email addresses
     * @param {string|Date} params.startDateTime - Start date/time (ISO string or YYYY-MM-DDTHH:mm:ss)
     * @param {string|Date} params.endDateTime - End date/time (ISO string or YYYY-MM-DDTHH:mm:ss)
     * @param {number} [params.authUserId] - Optional user ID whose token to use (defaults to organizer admin)
     * @param {string} [params.timeZone] - Time zone identifier (default: "Asia/Colombo")
     * @param {Object} [params.mockResponses] - Injected mock responses for unit testing
     */
    static async checkCalendarAvailability({
        emails = [],
        startDateTime,
        endDateTime,
        authUserId = null,
        timeZone = "Asia/Colombo",
        mockResponses = null
    }) {
        const cleanEmails = emails.map(e => String(e || "").trim().toLowerCase()).filter(Boolean);
        if (cleanEmails.length === 0) {
            return {
                success: false,
                error: "At least one participant email address is required.",
                participants: []
            };
        }

        // Format dates as YYYY-MM-DDTHH:mm:ss
        const formatDate = (val) => {
            if (!val) return null;
            const d = val instanceof Date ? val : new Date(val);
            if (isNaN(d.getTime())) return null;
            return d.toISOString().replace(/\.\d{3}Z$/, "").slice(0, 19);
        };

        const formattedStart = formatDate(startDateTime);
        const formattedEnd = formatDate(endDateTime);

        if (!formattedStart || !formattedEnd) {
            return {
                success: false,
                error: "Valid start and end date/time are required for availability checking.",
                participants: cleanEmails.map(e => ({ email: e, isAvailable: true, status: "UNKNOWN" }))
            };
        }

        // 1. If explicit mock responses injected (for automated unit/integration tests)
        if (mockResponses) {
            const participants = cleanEmails.map(email => {
                const mock = mockResponses[email] || {};
                const isAvailable = mock.isAvailable !== undefined ? mock.isAvailable : true;
                return {
                    email,
                    isAvailable,
                    status: isAvailable ? "FREE" : (mock.status || "BUSY"),
                    source: "mock",
                    scheduleItems: mock.scheduleItems || []
                };
            });
            const overallAvailable = participants.every(p => p.isAvailable);
            return {
                success: true,
                isMock: true,
                overallAvailable,
                participants,
                message: "Availability evaluated using mocked test data."
            };
        }

        // 2. If configured for simulation / mock mode or credentials not configured
        const isMockMode = process.env.MOCK_MICROSOFT_GRAPH === "true" ||
                           process.env.VIVA_GRAPH_MOCK === "true" ||
                           !this.isConfigured();

        if (isMockMode) {
            // Predictable simulation for development/testing:
            // Emails with "busy", "unavailable", or "conflict" are simulated as busy
            const participants = cleanEmails.map(email => {
                const lower = email.toLowerCase();
                const isBusy = lower.includes("unavailable") || lower.includes("busy") || lower.includes("conflict");
                return {
                    email,
                    isAvailable: !isBusy,
                    status: isBusy ? "BUSY" : "FREE",
                    source: "mock_simulation",
                    scheduleItems: isBusy ? [{
                        status: "busy",
                        subject: "Conflicting Commitment (Simulated)",
                        start: { dateTime: formattedStart, timeZone },
                        end: { dateTime: formattedEnd, timeZone }
                    }] : []
                };
            });
            const overallAvailable = participants.every(p => p.isAvailable);
            return {
                success: true,
                isMock: true,
                overallAvailable,
                participants,
                message: "Evaluated in simulated offline mode. Real Graph API credentials not configured or mock mode enabled."
            };
        }

        // 3. Live Microsoft Graph API call
        try {
            // Determine auth user ID: explicit parameter, or VIVA_ORGANIZER_AUTH_USER_ID, or first connected admin
            let targetUserId = authUserId || Number(process.env.VIVA_ORGANIZER_AUTH_USER_ID);
            if (!targetUserId || isNaN(targetUserId)) {
                const connectedAdmin = await prisma.users.findFirst({
                    where: {
                        role: { equals: "admin", mode: "insensitive" },
                        microsoft_integration: { is_connected: true }
                    },
                    select: { id: true }
                });
                if (connectedAdmin) targetUserId = connectedAdmin.id;
            }

            if (!targetUserId) {
                return {
                    success: false,
                    configured: true,
                    connected: false,
                    error: "No connected Microsoft account available to query calendar availability.",
                    participants: cleanEmails.map(e => ({ email: e, isAvailable: true, status: "UNKNOWN", source: "unverified" }))
                };
            }

            const auth = await this.getValidAccessToken(targetUserId);
            if (!auth?.token) {
                return {
                    success: false,
                    configured: true,
                    connected: false,
                    error: "Failed to acquire valid Microsoft Graph access token for availability query.",
                    participants: cleanEmails.map(e => ({ email: e, isAvailable: true, status: "UNKNOWN", source: "unverified" }))
                };
            }

            const requestUrl = "https://graph.microsoft.com/v1.0/me/calendar/getSchedule";
            const requestBody = {
                schedules: cleanEmails,
                startTime: { dateTime: formattedStart, timeZone },
                endTime: { dateTime: formattedEnd, timeZone },
                availabilityViewInterval: 30
            };

            const response = await fetch(requestUrl, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${auth.token}`,
                    "Content-Type": "application/json",
                    Prefer: `outlook.timezone="${timeZone}"`
                },
                body: JSON.stringify(requestBody)
            });

            if (!response.ok) {
                const errText = await response.text();
                console.warn(`[MS-GRAPH] getSchedule failed with HTTP ${response.status}: ${errText}`);
                return {
                    success: false,
                    httpStatus: response.status,
                    error: `Microsoft Graph getSchedule error (${response.statusText}): ${errText}`,
                    participants: cleanEmails.map(e => ({ email: e, isAvailable: true, status: "UNKNOWN", source: "graph_error" }))
                };
            }

            const data = await response.json();
            const results = Array.isArray(data.value) ? data.value : [];

            const participants = cleanEmails.map(email => {
                const result = results.find(r => r.scheduleId?.toLowerCase() === email.toLowerCase());
                if (!result) {
                    return { email, isAvailable: true, status: "UNKNOWN", source: "graph", scheduleItems: [] };
                }

                // Parse availabilityView: "0" = free, "1" = tentative, "2" = busy, "3" = out of office, "4" = working elsewhere
                const viewStr = String(result.availabilityView || "0");
                const hasBusyDigit = /[1234]/.test(viewStr);
                const items = Array.isArray(result.scheduleItems) ? result.scheduleItems : [];
                const isBusy = hasBusyDigit || items.some(item => (item.status || "").toLowerCase() !== "free");

                return {
                    email,
                    isAvailable: !isBusy,
                    status: isBusy ? "BUSY" : "FREE",
                    availabilityView: viewStr,
                    scheduleItems: items,
                    source: "graph",
                    error: result.error ? result.error.message : null
                };
            });

            const overallAvailable = participants.every(p => p.isAvailable);
            return {
                success: true,
                isMock: false,
                overallAvailable,
                participants,
                message: "Outlook calendar availability successfully retrieved via Microsoft Graph."
            };
        } catch (error) {
            console.error("[MS-GRAPH] Availability check exception:", error);
            return {
                success: false,
                error: error.message || "Network exception querying Microsoft Graph availability.",
                participants: cleanEmails.map(e => ({ email: e, isAvailable: true, status: "UNKNOWN", source: "exception" }))
            };
        }
    }

}

module.exports = MicrosoftGraphService;
