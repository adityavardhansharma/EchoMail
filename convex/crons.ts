import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.interval("reconcile received mail", { minutes: 30 }, internal.ingest.reconcile, {});
crons.interval("revive stalled Resend history fetches", { minutes: 30 }, internal.history.revive, {});
crons.interval("refresh domains waiting on DNS", { minutes: 30 }, internal.domainActions.refreshUnverified, {});
crons.daily("empty trash older than 30 days", { hourUTC: 3, minuteUTC: 17 }, internal.maintenance.purgeTrash, {});
crons.interval("bring back snoozed threads and follow-ups", { minutes: 15 }, internal.mail.wakeDue, {});
crons.interval("clear finished agent sessions and dry-run tokens", { minutes: 30 }, internal.agentData.sweepSessions, {});
crons.daily("prune the thread change log", { hourUTC: 4, minuteUTC: 11 }, internal.sync.prune, {});
crons.daily("prune old webhook events and dedupe marks", { hourUTC: 4, minuteUTC: 41 }, internal.housekeeping.prune, {});
export default crons;
