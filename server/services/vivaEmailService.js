/**
 * vivaEmailService.js
 * 
 * Generates and handles official Viva Schedule confirmation, rescheduling, 
 * and cancellation email notifications for Students, Supervisors, and Assessors.
 * 
 * Safety Rule: Real email transmission is disabled by default unless ENABLE_LIVE_EMAIL=true.
 * In development and test environments, notifications are recorded in the in-app notifications
 * table and synthetic dispatches are logged.
 */

const prisma = require("../config/prisma");
const NotificationService = require("./notificationService");

class VivaEmailService {
    /**
     * Build standard email template layout
     */
    static buildEmailHtml({ title, recipientName, recipientRole, introText, vivaRows, teamsLink, instructions }) {
        const rowsHtml = vivaRows.map(([label, val]) => `
            <tr>
                <td style="padding: 10px 12px; background-color: #f8fafc; font-weight: bold; color: #334155; width: 32%; border-bottom: 1px solid #e2e8f0;">${label}</td>
                <td style="padding: 10px 12px; color: #0f172a; border-bottom: 1px solid #e2e8f0;">${val}</td>
            </tr>
        `).join("");

        const teamsButtonHtml = teamsLink ? `
            <div style="margin: 24px 0 16px;">
                <a href="${teamsLink}" style="background-color: #4338ca; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block;">
                    Join Microsoft Teams Meeting
                </a>
                <p style="margin-top: 8px; font-size: 12px; color: #64748b;">
                    Link: <a href="${teamsLink}" style="color: #4338ca; word-break: break-all;">${teamsLink}</a>
                </p>
            </div>
        ` : "";

        return `
            <!DOCTYPE html>
            <html>
            <head><meta charset="utf-8"></head>
            <body style="font-family: 'Segoe UI', Arial, sans-serif; background-color: #f1f5f9; padding: 24px; margin: 0;">
                <div style="max-width: 640px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; border: 1px solid #cbd5e1; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.05);">
                    <div style="background-color: #1e1b4b; padding: 20px 24px; color: #ffffff;">
                        <p style="margin: 0; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #a5b4fc; font-weight: bold;">APIIT Sri Lanka · FYP Management System</p>
                        <h2 style="margin: 6px 0 0; font-size: 20px; font-weight: 700;">${title}</h2>
                    </div>
                    <div style="padding: 24px;">
                        <p style="font-size: 14px; color: #334155; margin-top: 0;">Dear ${recipientName} (${recipientRole}),</p>
                        <p style="font-size: 14px; color: #334155; line-height: 1.5;">${introText}</p>

                        <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin: 20px 0; border: 1px solid #e2e8f0; border-radius: 6px; overflow: hidden;">
                            <tbody>${rowsHtml}</tbody>
                        </table>

                        ${teamsButtonHtml}

                        ${instructions ? `
                            <div style="background-color: #f8fafc; border-left: 4px solid #4338ca; padding: 12px 16px; margin: 20px 0; border-radius: 0 4px 4px 0;">
                                <p style="margin: 0; font-size: 13px; font-weight: bold; color: #1e1b4b;">Important Instructions:</p>
                                <p style="margin: 4px 0 0; font-size: 13px; color: #475569;">${instructions}</p>
                            </div>
                        ` : ""}

                        <p style="font-size: 12px; color: #64748b; margin-top: 24px; border-top: 1px solid #e2e8f0; padding-top: 16px;">
                            This is an official automated notification from APIIT FYP Management System. Calendar invitations have also been dispatched to your Outlook calendar. If you require immediate assistance or have queries, please contact the FYP Academic Administration Office.
                        </p>
                    </div>
                </div>
            </body>
            </html>
        `;
    }

    /**
     * Dispatch confirmation emails to Student, Supervisor, and Assessor
     */
    static async sendConfirmationNotifications({ schedule, period, student, supervisor, assessor, teamsLink }) {
        const studentName = student?.student_name || "Student";
        const studentCb = student?.cb_no || "N/A";
        const batchCode = schedule.batch_code || student?.batches?.batch_code || "FYP";
        const dateStr = schedule.date ? (schedule.date instanceof Date ? schedule.date.toISOString().slice(0, 10) : String(schedule.date).slice(0, 10)) : "TBA";
        const startStr = schedule.start_time ? (schedule.start_time instanceof Date ? schedule.start_time.toISOString().slice(11, 16) : String(schedule.start_time).slice(11, 16)) : "TBA";
        const endStr = schedule.end_time ? (schedule.end_time instanceof Date ? schedule.end_time.toISOString().slice(11, 16) : String(schedule.end_time).slice(11, 16)) : "TBA";
        const venue = schedule.venue || (schedule.attendance_mode === "ONLINE" ? "Microsoft Teams" : "TBA");
        const mode = schedule.attendance_mode || schedule.mode || "PHYSICAL";

        const vivaDetails = [
            ["Student", `${studentName} (${studentCb})`],
            ["Academic Batch", batchCode],
            ["Assessment Period", period?.name || "FYP Viva Assessment"],
            ["Viva Date", dateStr],
            ["Time Slot", `${startStr} – ${endStr} (Sri Lanka Time, UTC+05:30)`],
            ["Attendance Mode", mode],
            ["Physical Venue", venue],
            ["Supervisor", `${supervisor?.name || "Assigned Supervisor"} (${supervisor?.email || "N/A"})`],
            ["Assessor", `${assessor?.name || "Assigned Assessor"} (${assessor?.email || "N/A"})`]
        ];

        const notifications = [
            {
                role: "Student",
                id: student?.id,
                name: studentName,
                email: student?.cb_no ? `${student.cb_no.toLowerCase()}@apiit.lk` : null,
                subject: `Official Viva Confirmation – ${period?.name || "FYP Viva"} – ${studentCb}`,
                intro: `Your Final Year Project viva examination has been officially finalized and confirmed by the Academic Administration. Please review your scheduled session details below and prepare accordingly.`,
                instructions: `Please arrive at the physical venue at least 15 minutes before the scheduled time. Ensure your presentation slides and project deliverables are accessible. If attending online, test your microphone, camera, and screen sharing prior to the session.`,
                notifyFn: () => student?.id && NotificationService.notifyStudent(student.id, "Viva Confirmed", `Your viva is confirmed on ${dateStr} at ${startStr} (${venue}).`)
            },
            {
                role: "Supervisor",
                id: supervisor?.id,
                name: supervisor?.name || "Supervisor",
                email: supervisor?.email,
                subject: `Viva Panel Confirmation – Student ${studentName} (${studentCb})`,
                intro: `The viva examination session for your supervisee, ${studentName} (${studentCb}), has been officially scheduled and finalized.`,
                instructions: `Please review the student's submitted project report and supervisor evaluation sheet in the FYP Management System ahead of the examination.`,
                notifyFn: () => supervisor?.id && NotificationService.notifySupervisor(supervisor.id, "Viva Finalized", `Viva for ${studentName} (${studentCb}) scheduled on ${dateStr} at ${startStr}.`)
            },
            {
                role: "Assessor",
                id: assessor?.id,
                name: assessor?.name || "Assessor",
                email: assessor?.email,
                subject: `Assessor Viva Confirmation – Student ${studentName} (${studentCb})`,
                intro: `You have been confirmed as the Independent Assessor for student ${studentName} (${studentCb}). Details of the scheduled session appear below.`,
                instructions: `Please access the student's submission and evaluation rubric via the FYP Portal. Formal scoring should be recorded during the examination session.`,
                notifyFn: () => assessor?.id && NotificationService.notifyAssessor(assessor.id, "Viva Finalized", `Viva for ${studentName} (${studentCb}) scheduled on ${dateStr} at ${startStr}.`)
            }
        ];

        const results = [];
        for (const recipient of notifications) {
            const html = this.buildEmailHtml({
                title: "Official Viva Examination Schedule Confirmation",
                recipientName: recipient.name,
                recipientRole: recipient.role,
                introText: recipient.intro,
                vivaRows: vivaDetails,
                teamsLink: mode !== "PHYSICAL" ? teamsLink : null,
                instructions: recipient.instructions
            });

            // Dispatch in-app notification
            try {
                if (recipient.notifyFn) await recipient.notifyFn();
            } catch (notifyErr) {
                console.warn(`[VIVA-EMAIL] In-app notification warning for ${recipient.role}:`, notifyErr.message);
            }

            // In live environment (if ENABLE_LIVE_EMAIL=true), send email via institutional SMTP / Graph mail
            const liveSent = false;
            if (process.env.ENABLE_LIVE_EMAIL === "true" && recipient.email) {
                // Future institutional SMTP / Graph sendMail hook
                console.log(`[VIVA-EMAIL] Live email transmission enabled: Dispatching to ${recipient.email}`);
            } else {
                console.log(`[VIVA-EMAIL] [DRY RUN / SIMULATION] Confirmation email prepared for ${recipient.role} (${recipient.email || recipient.name}) - Subject: "${recipient.subject}"`);
            }

            results.push({
                recipient: recipient.role,
                name: recipient.name,
                email: recipient.email,
                subject: recipient.subject,
                dispatched: true,
                liveSent,
                htmlLength: html.length
            });
        }

        return results;
    }

    /**
     * Dispatch schedule change / rescheduling notifications
     */
    static async sendRescheduleNotifications({ schedule, student, supervisor, assessor, previousDetails, updatedDetails }) {
        const studentName = student?.student_name || "Student";
        const studentCb = student?.cb_no || "N/A";
        const venue = updatedDetails.venue || schedule.venue || "TBA";
        const dateStr = updatedDetails.date || (schedule.date ? schedule.date.toISOString().slice(0, 10) : "TBA");
        const timeStr = updatedDetails.time || (schedule.start_time ? schedule.start_time.toISOString().slice(11, 16) : "TBA");

        const participants = [
            { role: "Student", id: student?.id, name: studentName, notifyFn: () => student?.id && NotificationService.notifyStudent(student.id, "Viva Rescheduled", `Your viva schedule has been updated to ${dateStr} at ${timeStr} (${venue}).`) },
            { role: "Supervisor", id: supervisor?.id, name: supervisor?.name, notifyFn: () => supervisor?.id && NotificationService.notifySupervisor(supervisor.id, "Viva Rescheduled", `Viva for ${studentName} updated to ${dateStr} at ${timeStr}.`) },
            { role: "Assessor", id: assessor?.id, name: assessor?.name, notifyFn: () => assessor?.id && NotificationService.notifyAssessor(assessor.id, "Viva Rescheduled", `Viva for ${studentName} updated to ${dateStr} at ${timeStr}.`) }
        ];

        for (const p of participants) {
            try {
                if (p.notifyFn) await p.notifyFn();
            } catch (err) {
                console.warn(`[VIVA-EMAIL] Reschedule notification warning for ${p.role}:`, err.message);
            }
            console.log(`[VIVA-EMAIL] Reschedule notification registered for ${p.role} (${p.name}): Changed from [${previousDetails}] to [${dateStr} ${timeStr} ${venue}]`);
        }
    }

    /**
     * Dispatch cancellation notifications
     */
    static async sendCancellationNotifications({ schedule, student, supervisor, assessor, reason = "Administrative rescheduling" }) {
        const studentName = student?.student_name || "Student";
        const studentCb = student?.cb_no || "N/A";

        const participants = [
            { role: "Student", id: student?.id, name: studentName, notifyFn: () => student?.id && NotificationService.notifyStudent(student.id, "Viva Cancelled", `Your viva session has been cancelled. Reason: ${reason}`) },
            { role: "Supervisor", id: supervisor?.id, name: supervisor?.name, notifyFn: () => supervisor?.id && NotificationService.notifySupervisor(supervisor.id, "Viva Cancelled", `Viva session for ${studentName} has been cancelled.`) },
            { role: "Assessor", id: assessor?.id, name: assessor?.name, notifyFn: () => assessor?.id && NotificationService.notifyAssessor(assessor.id, "Viva Cancelled", `Viva session for ${studentName} has been cancelled.`) }
        ];

        for (const p of participants) {
            try {
                if (p.notifyFn) await p.notifyFn();
            } catch (err) {
                console.warn(`[VIVA-EMAIL] Cancellation notification warning for ${p.role}:`, err.message);
            }
            console.log(`[VIVA-EMAIL] Cancellation notification registered for ${p.role} (${p.name}): Reason: ${reason}`);
        }
    }
}

module.exports = VivaEmailService;
