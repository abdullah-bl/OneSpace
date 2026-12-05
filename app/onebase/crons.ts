import { cronJobs } from "onebase/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.interval("purge expired download tickets", { minutes: 30 }, internal.files.purgeTickets);
crons.interval("purge expired document tickets", { minutes: 30 }, internal.documents.purgeTickets);
crons.interval("purge expired publication tickets", { minutes: 30 }, internal.publications.purgeTickets);
crons.interval("purge expired app test links", { minutes: 30 }, internal.apps.purgeTests);
crons.interval("purge expired page approvals", { minutes: 30 }, internal.pageLive.purgeApprovals);
crons.interval("purge expired connector sign-ins", { minutes: 30 }, internal.connectorAuth.purgeSignins);
// plans/13: plans/11 quiz publications become apps whose handler marks them (a no-op once none are left).
crons.interval("migrate quiz forms to apps", { minutes: 30 }, internal.apps.migrateQuizForms);
// Scheduled tasks (schedules.ts): fire what is due, as its creator, every minute.
crons.interval("run scheduled tasks", { minutes: 1 }, internal.schedules.tick, {});
// plans/21 §3: tasks past their date fire their space's «task.overdue» triggers.
crons.interval("overdue task triggers", { minutes: 5 }, internal.triggers.overdueTick, {});
// plans/21 §4: tasks an agent waits on until a date wake it; open agent tasks with no progress are flagged once.
crons.interval("wake tasks waiting for a date", { minutes: 1 }, internal.lasting.waitTick, {});
crons.interval("flag stuck agent tasks", { minutes: 30 }, internal.lasting.stuckTick, {});
// Folder sync (folderSync.ts): copy due folders into their spaces. Does nothing without SYNC_ROOT.
crons.interval("sync folders", { minutes: 5 }, internal.folderSync.tick, {});
export default crons;
