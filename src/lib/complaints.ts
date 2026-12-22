import type { ComplaintCategory, ComplaintStatus, Prisma, Role, Severity, SupplyType } from "@prisma/client";
import { prisma, type Db } from "./db";
import type { SessionUser } from "./auth";
import { canResolveComplaints, canSubmitComplaints, canTakeAction, complaintScope } from "./access";
import {
  CATEGORIES,
  categoryLabel,
  isManagement,
  isManagementTeam,
  ROLE_LABELS,
  SEVERITIES,
  SEVERITY_LABELS,
  SUPPLY_TYPES,
} from "./constants";
import { AppError, badRequest, forbidden, notFound } from "./errors";
import { notifyUsers } from "./notifications";
import { COMPLAINT_PUSH_TEXT, PUSH_TEXTS } from "./push/config";
import {
  deadlineFor,
  isAssignableCategory,
  nextStage,
  poolRoles,
  severityFor,
  TIME_LIMITS,
  UNCLASSIFIED_LIMIT_MS,
} from "./routing";
import { elapsedSeconds, formatDuration, formatKarachi, karachiYear } from "./time";

const userBrief = { select: { id: true, name: true, email: true, role: true } } as const;

const complaintInclude = {
  site: { select: { id: true, code: true, name: true, area: true, address: true } },
  submittedBy: { select: { id: true, name: true, email: true } },
  resolvedBy: userBrief,
  assignedTo: userBrief,
  respondedBy: userBrief,
} satisfies Prisma.ComplaintInclude;

export type ComplaintWithRelations = Prisma.ComplaintGetPayload<{ include: typeof complaintInclude }>;

/** `now` exists only so seeds/tests can control the clock; API routes never pass it. */
type Clock = { now?: Date };

const TX = { maxWait: 15_000, timeout: 15_000 };

export type NewComplaintInput = { title?: unknown; category?: unknown; supplyType?: unknown; description?: unknown };

function validateInput(input: NewComplaintInput) {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const category = input.category as ComplaintCategory;
  if (title.length < 3 || title.length > 150) throw badRequest("Title must be between 3 and 150 characters.");
  if (description.length < 3 || description.length > 4000)
    throw badRequest("Description must be between 3 and 4000 characters.");
  if (!CATEGORIES.includes(category)) throw badRequest("Please choose a valid category.");
  let supplyType: SupplyType | null = null;
  if (category === "STOCK_SUPPLIES") {
    if (!SUPPLY_TYPES.includes(input.supplyType as SupplyType)) throw badRequest("Please choose Stationery or Housekeeping.");
    supplyType = input.supplyType as SupplyType;
  }
  return { title, description, category, supplyType };
}

const cleanRemark = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (t.length > 1000) throw badRequest("Remarks can be at most 1000 characters.");
  return t || null;
};

async function activeUsersWithRoles(db: Db, roles: Role[]) {
  return db.user.findMany({ where: { role: { in: roles }, isActive: true }, select: { id: true } });
}

const limitText = (ms: number) => formatDuration(Math.round(ms / 1000));

/**
 * Supervisor submits a complaint. The site comes from the supervisor's DB assignment, never
 * from the request. The category decides who gets it first (Senior Manager and Admin, or the
 * Senior Manager only) and its severity. Complaint, reference number, routing events and
 * notifications are written in one transaction.
 */
export async function createComplaint(user: SessionUser, input: NewComplaintInput, clock: Clock = {}) {
  if (!canSubmitComplaints(user)) {
    throw user.role === "SITE_SUPERVISOR"
      ? badRequest("Your account is not assigned to a site. Ask an Admin to assign one.")
      : forbidden("Only Site Supervisors can submit complaints.");
  }
  const data = validateInput(input);
  const now = clock.now ?? new Date();
  const severity = severityFor(data.category, data.supplyType);

  return prisma.$transaction(async (tx) => {
    const site = await tx.site.findUnique({ where: { id: user.siteId! } });
    if (!site) throw badRequest("Assigned site no longer exists.");

    const year = karachiYear(now);
    const counter = await tx.counter.upsert({
      where: { key: `complaint-${year}` },
      create: { key: `complaint-${year}`, value: 1 },
      update: { value: { increment: 1 } },
    });
    const reference = `CMP-${year}-${String(counter.value).padStart(5, "0")}`;

    const complaint = await tx.complaint.create({
      data: {
        ...data,
        reference,
        status: "OPEN",
        siteId: site.id,
        submittedById: user.id,
        submittedAt: now,
        routed: true,
        severity,
        stage: "FIRST",
        stageStartedAt: now,
        deadlineAt: deadlineFor({ severity, stage: "FIRST", respondedAt: null }, now),
      },
      include: complaintInclude,
    });

    const recipients = await activeUsersWithRoles(tx, poolRoles(data.category, "FIRST"));
    if (recipients.length) {
      await tx.complaintEvent.createMany({
        data: recipients.map((r) => ({ complaintId: complaint.id, kind: "ROUTED" as const, toUserId: r.id, stage: "FIRST" as const, createdAt: now })),
      });
    }
    await notifyUsers(
      tx,
      recipients.map((r) => r.id),
      {
        type: "COMPLAINT_SUBMITTED",
        title: complaint.title,
        message: `${site.name} · ${categoryLabel(complaint.category, complaint.supplyType)} · ${severity ? SEVERITY_LABELS[severity] : "Severity to choose"} · ${reference} · submitted by ${user.name}`,
        link: `/complaints/${complaint.id}`,
        siteId: site.id,
        complaintId: complaint.id,
      },
      { kind: "COMPLAINT", content: { ...COMPLAINT_PUSH_TEXT, url: `/complaints/${complaint.id}`, tag: `complaint-${complaint.id}` } },
    );

    return complaint;
  }, TX);
}

/**
 * Returns the complaint only if the user may see it. Out-of-scope and missing
 * complaints both yield null so that other complaint ids are not revealed.
 */
export async function getComplaintForUser(user: SessionUser, id: string): Promise<ComplaintWithRelations | null> {
  return prisma.complaint.findFirst({ where: { AND: [{ id }, complaintScope(user)] }, include: complaintInclude });
}

type Holdable = {
  status: ComplaintStatus;
  routed: boolean;
  category: ComplaintCategory;
  stage: ComplaintWithRelations["stage"];
  assignedToId: string | null;
};

/** Is `user` the person (or in the group) currently responsible for the complaint? */
export function holdsComplaint(user: Pick<SessionUser, "id" | "role">, c: Holdable): boolean {
  if (c.status !== "OPEN" || !c.routed) return false;
  if (c.assignedToId) return c.assignedToId === user.id;
  return poolRoles(c.category, c.stage).includes(user.role);
}

/** What the signed-in user may do with this complaint right now (drives the buttons). */
export function complaintPermissions(user: SessionUser, c: ComplaintWithRelations, runningActionBy: string | null) {
  const holds = holdsComplaint(user, c);
  const open = c.status === "OPEN";
  const needsSeverity = c.routed && open && !c.severity;
  return {
    respond: holds && !c.respondedAt && !!c.severity,
    resolve: open && canResolveComplaints(user) && c.submittedById === user.id,
    assign:
      user.role === "SENIOR_MANAGER" && open && c.routed && c.stage === "FIRST" && !c.respondedAt && isAssignableCategory(c.category),
    chooseSeverity: needsSeverity && (user.role === "SENIOR_MANAGER" ? c.stage === "FIRST" : holds),
    startAction: canTakeAction(user) && open && c.routed && !!c.respondedAt && !runningActionBy,
    stopAction: canTakeAction(user) && open && runningActionBy === user.id,
    remark: canTakeAction(user),
  };
}

async function loadForAction(user: SessionUser, id: string) {
  const c = await getComplaintForUser(user, id);
  if (!c) throw notFound("Complaint not found.");
  return c;
}

/** Respond: the holder accepts the complaint. Their resolve clock starts now. */
export async function respondComplaint(user: SessionUser, id: string, input: { remark?: unknown } = {}, clock: Clock = {}) {
  const remark = cleanRemark(input.remark);
  const c = await loadForAction(user, id);
  if (!c.routed) throw badRequest("This older complaint has no Respond step. It can be resolved directly.");
  if (c.status !== "OPEN") throw new AppError(409, "This complaint is already resolved.");
  if (c.respondedAt) {
    if (c.respondedById === user.id) return { complaint: c, alreadyResponded: true };
    throw new AppError(409, `${c.respondedBy?.name ?? "Someone"} already responded to this complaint.`);
  }
  if (!holdsComplaint(user, c)) throw forbidden("This complaint is not with you.");
  if (!c.severity) throw badRequest("Choose Critical, Major or Minor first.");
  const now = clock.now ?? new Date();
  const won = await prisma.$transaction(async (tx) => {
    const { count } = await tx.complaint.updateMany({
      where: { id, status: "OPEN", respondedAt: null, stage: c.stage, assignedToId: c.assignedToId },
      data: {
        respondedAt: now,
        respondedById: user.id,
        responseSeconds: elapsedSeconds(c.stageStartedAt ?? c.submittedAt, now),
        assignedToId: user.id,
        deadlineAt: deadlineFor({ severity: c.severity, stage: c.stage, respondedAt: now }, now),
      },
    });
    if (count !== 1) return false;
    await tx.complaintEvent.create({ data: { complaintId: id, kind: "RESPONDED", actorId: user.id, stage: c.stage, remark, createdAt: now } });
    return true;
  }, TX);
  const fresh = await loadForAction(user, id);
  if (!won) {
    if (fresh.respondedById === user.id) return { complaint: fresh, alreadyResponded: true };
    throw new AppError(409, `${fresh.respondedBy?.name ?? "Someone"} already responded to this complaint.`);
  }
  return { complaint: fresh, alreadyResponded: false };
}

export type ResolveResult = { complaint: ComplaintWithRelations; alreadyResolved: boolean };

/**
 * Marks a complaint Resolved. Idempotent and race-safe: the write is a single conditional
 * UPDATE (`WHERE status = 'OPEN'`), so only the first successful request sets resolver,
 * timestamp and durations; later or concurrent requests receive the original record.
 * Routed complaints can only be resolved by their holder after responding; older complaints
 * by any management user, as before.
 */
export async function resolveComplaint(
  user: SessionUser,
  id: string,
  clock: Clock = {},
  input: { remark?: unknown } = {},
): Promise<ResolveResult> {
  if (!canResolveComplaints(user)) throw forbidden("Only the site supervisor who submitted a complaint can mark it as resolved.");
  const remark = cleanRemark(input.remark);
  const existing = await getComplaintForUser(user, id);
  if (!existing) throw notFound("Complaint not found.");
  if (existing.submittedById !== user.id) throw forbidden("You can only resolve complaints you submitted.");

  let won = false;
  if (existing.status === "OPEN") {
    const resolvedAt = clock.now ?? new Date();
    const seconds = elapsedSeconds(existing.submittedAt, resolvedAt);
    won = await prisma.$transaction(async (tx) => {
      const { count } = await tx.complaint.updateMany({
        where: { id, status: "OPEN", resolvedAt: null },
        data: {
          status: "RESOLVED",
          resolvedById: user.id,
          resolvedAt,
          resolutionSeconds: seconds,
          resolveSeconds: existing.respondedAt ? elapsedSeconds(existing.respondedAt, resolvedAt) : null,
          deadlineAt: null,
        },
      });
      if (count !== 1) return false;
      // A running action ends with the complaint.
      const running = await tx.complaintAction.findMany({ where: { complaintId: id, stoppedAt: null } });
      for (const a of running) {
        await tx.complaintAction.update({ where: { id: a.id }, data: { stoppedAt: resolvedAt, seconds: elapsedSeconds(a.startedAt, resolvedAt) } });
      }
      if (existing.routed) {
        await tx.complaintEvent.create({ data: { complaintId: id, kind: "RESOLVED", actorId: user.id, stage: existing.stage, remark, createdAt: resolvedAt } });
      }
      // Everyone in management who received or handled this complaint is told it is resolved.
      const c = await tx.complaint.findUniqueOrThrow({
        where: { id },
        select: { title: true, reference: true, siteId: true, site: { select: { name: true } } },
      });
      const [notified, events] = await Promise.all([
        tx.notification.findMany({ where: { complaintId: id }, select: { recipientId: true } }),
        tx.complaintEvent.findMany({ where: { complaintId: id }, select: { toUserId: true, actorId: true } }),
      ]);
      const involved = new Set<string>([
        ...notified.map((n) => n.recipientId),
        ...events.flatMap((e) => [e.toUserId, e.actorId]).filter((x): x is string => !!x),
        ...(existing.respondedById ? [existing.respondedById] : []),
      ]);
      involved.delete(user.id);
      const recipients = await tx.user.findMany({
        where: { id: { in: [...involved] }, isActive: true, role: { not: "SITE_SUPERVISOR" } },
        select: { id: true },
      });
      await notifyUsers(
        tx,
        recipients.map((r) => r.id),
        {
          type: "COMPLAINT_RESOLVED",
          title: `Resolved: ${c.title}`,
          message: `${c.site.name} · ${c.reference} · marked resolved by ${user.name} (site supervisor) after ${formatDuration(seconds)}`,
          link: `/complaints/${id}`,
          siteId: c.siteId,
          complaintId: id,
        },
        { kind: "COMPLAINT", content: { ...PUSH_TEXTS.resolved, url: `/complaints/${id}`, tag: `complaint-${id}` } },
      );
      return true;
    }, TX);
  }

  const complaint = await prisma.complaint.findUnique({ where: { id }, include: complaintInclude });
  if (!complaint) throw new AppError(500, "Complaint disappeared during resolution.");
  return { complaint, alreadyResolved: !won };
}

/**
 * Senior Manager hands a complaint (Gateway/Software, Testing Equipment, Site Infrastructure/Safety, Other)
 * to Admin, the GM, HR or themself. For "Other" a severity must be chosen. The new person gets the full
 * response time; assigning to the GM puts it at the GM step, so the next step is the Director.
 * The GM uses the same call (severity only) when an unclassified "Other" complaint was escalated to them.
 */
export async function assignComplaint(
  user: SessionUser,
  id: string,
  input: { assigneeId?: unknown; severity?: unknown; remark?: unknown },
  clock: Clock = {},
) {
  const remark = cleanRemark(input.remark);
  const c = await loadForAction(user, id);
  const perms = complaintPermissions(user, c, null);
  if (!perms.assign && !perms.chooseSeverity) throw forbidden("You cannot assign this complaint.");
  let severity: Severity | null = c.severity;
  if (!severity) {
    if (!SEVERITIES.includes(input.severity as Severity)) throw badRequest("Choose Critical, Major or Minor.");
    severity = input.severity as Severity;
  }

  // The person who will hold it: the chosen Admin/GM/HR user, or yourself.
  let assignee: { id: string; name: string; role: Role } = { id: user.id, name: user.name, role: user.role };
  const wanted = typeof input.assigneeId === "string" ? input.assigneeId : "";
  if (perms.assign) {
    if (!wanted) throw badRequest("Choose who should handle this complaint.");
    if (wanted !== user.id) {
      const found = await prisma.user.findUnique({ where: { id: wanted }, select: { id: true, name: true, role: true, isActive: true } });
      if (!found || !found.isActive || !["ADMIN", "GM", "HR"].includes(found.role))
        throw badRequest("Choose an active Admin, GM or HR user.");
      assignee = found;
    }
  } else if (wanted && wanted !== user.id) {
    throw forbidden("You can only choose the severity of this complaint.");
  }

  const now = clock.now ?? new Date();
  const stage = perms.assign ? (assignee.role === "GM" ? "GM" : "FIRST") : c.stage;
  const { count } = await prisma.$transaction(async (tx) => {
    const res = await tx.complaint.updateMany({
      where: { id, status: "OPEN", respondedAt: null, stage: c.stage, assignedToId: c.assignedToId, stageStartedAt: c.stageStartedAt },
      data: {
        severity,
        stage,
        assignedToId: assignee.id,
        stageStartedAt: now,
        deadlineAt: deadlineFor({ severity, stage, respondedAt: null }, now),
      },
    });
    if (res.count !== 1) return res;
    await tx.complaintEvent.create({
      data: { complaintId: id, kind: "ASSIGNED", actorId: user.id, toUserId: assignee.id, stage, remark, createdAt: now },
    });
    if (assignee.id !== user.id) {
      await notifyUsers(
        tx,
        [assignee.id],
        {
          type: "COMPLAINT_ASSIGNED",
          title: `Assigned to you: ${c.title}`,
          message: `${c.site.name} · ${categoryLabel(c.category, c.supplyType)} · ${SEVERITY_LABELS[severity]} · ${c.reference} · assigned by ${user.name}. Respond within ${limitText(TIME_LIMITS[severity].respondMs)}.`,
          link: `/complaints/${id}`,
          siteId: c.siteId,
          complaintId: id,
        },
        { kind: "COMPLAINT", content: { ...PUSH_TEXTS.assigned, url: `/complaints/${id}`, tag: `complaint-${id}` } },
      );
    }
    return res;
  }, TX);
  if (count !== 1) throw new AppError(409, "This complaint changed in the meantime. Reload and try again.");
  return loadForAction(user, id);
}

/** Start Action: while the resolve clock runs. One running action per complaint. */
export async function startAction(user: SessionUser, id: string, input: { remark?: unknown } = {}, clock: Clock = {}) {
  if (!canTakeAction(user)) throw forbidden("Supervisors cannot start actions.");
  const remark = cleanRemark(input.remark);
  const c = await loadForAction(user, id);
  if (c.status !== "OPEN") throw badRequest("This complaint is already resolved.");
  if (!c.routed || !c.respondedAt) throw badRequest("An action can start once the complaint has been responded to.");
  const now = clock.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const running = await tx.complaintAction.findFirst({ where: { complaintId: id, stoppedAt: null }, include: { startedBy: { select: { name: true } } } });
    if (running) throw new AppError(409, `An action is already running (started by ${running.startedBy.name}).`);
    const a = await tx.complaintAction.create({ data: { complaintId: id, startedById: user.id, startedAt: now } });
    await tx.complaintEvent.create({ data: { complaintId: id, kind: "ACTION_STARTED", actorId: user.id, stage: c.stage, remark, createdAt: now } });
    return a;
  }, TX);
}

/** Stop Action: only the account that started it. */
export async function stopAction(user: SessionUser, id: string, input: { remark?: unknown } = {}, clock: Clock = {}) {
  if (!canTakeAction(user)) throw forbidden("Supervisors cannot stop actions.");
  const remark = cleanRemark(input.remark);
  const c = await loadForAction(user, id);
  const now = clock.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const running = await tx.complaintAction.findFirst({ where: { complaintId: id, stoppedAt: null }, include: { startedBy: { select: { name: true } } } });
    if (!running) throw badRequest("No action is running.");
    if (running.startedById !== user.id) throw forbidden(`Only ${running.startedBy.name}, who started this action, can stop it.`);
    const a = await tx.complaintAction.update({
      where: { id: running.id },
      data: { stoppedAt: now, seconds: elapsedSeconds(running.startedAt, now) },
    });
    await tx.complaintEvent.create({ data: { complaintId: id, kind: "ACTION_STOPPED", actorId: user.id, stage: c.stage, remark, createdAt: now } });
    return a;
  }, TX);
}

/** Who held the complaint: the assigned person, or the people in the group that held it (by name). */
async function holderText(c: { assignedTo: { name: string } | null; category: ComplaintCategory; stage: ComplaintWithRelations["stage"] }) {
  if (c.assignedTo) return c.assignedTo.name;
  const roles = poolRoles(c.category, c.stage);
  const people = await prisma.user.findMany({
    where: { role: { in: roles }, isActive: true },
    orderBy: [{ role: "asc" }, { name: "asc" }],
    select: { name: true, role: true },
  });
  return people.length
    ? people.map((p) => `${p.name} (${ROLE_LABELS[p.role]})`).join(", ")
    : roles.map((r) => ROLE_LABELS[r]).join(" / ");
}

/**
 * Moves every complaint whose deadline has passed one step up (first person → GM → Director)
 * and notifies the new holder(s). Safe to run from several workers at once: each move is a
 * conditional update on the deadline it read. Returns how many complaints moved.
 */
export async function runEscalations(now: Date = new Date()): Promise<number> {
  const due = await prisma.complaint.findMany({
    where: { status: "OPEN", routed: true, deadlineAt: { lte: now } },
    include: { assignedTo: { select: { name: true } }, site: { select: { name: true } } },
    orderBy: { deadlineAt: "asc" },
    take: 100,
  });
  let moved = 0;
  for (const c of due) {
    const previous = await holderText(c);
    let stage = nextStage(c.stage);
    let recipients = stage ? await activeUsersWithRoles(prisma, poolRoles(c.category, stage)) : [];
    // Nobody holds the GM role: go straight to the Director.
    if (stage === "GM" && recipients.length === 0) {
      stage = "DIRECTOR";
      recipients = await activeUsersWithRoles(prisma, ["DIRECTOR"]);
    }
    const ok = await prisma.$transaction(async (tx) => {
      if (!stage) {
        const r = await tx.complaint.updateMany({ where: { id: c.id, deadlineAt: c.deadlineAt }, data: { deadlineAt: null } });
        return r.count === 1 && false;
      }
      const { count } = await tx.complaint.updateMany({
        where: { id: c.id, status: "OPEN", stage: c.stage, deadlineAt: c.deadlineAt },
        data: {
          stage,
          assignedToId: null,
          stageStartedAt: now,
          deadlineAt: deadlineFor({ severity: c.severity, stage, respondedAt: c.respondedAt }, now),
        },
      });
      if (count !== 1) return false;
      if (recipients.length) {
        await tx.complaintEvent.createMany({
          data: recipients.map((r) => ({
            complaintId: c.id,
            kind: "ESCALATED" as const,
            toUserId: r.id,
            fromUserId: c.assignedToId,
            stage,
            createdAt: now,
          })),
        });
      } else {
        await tx.complaintEvent.create({ data: { complaintId: c.id, kind: "ESCALATED", fromUserId: c.assignedToId, stage, createdAt: now } });
      }
      const missed = !c.severity
        ? `no severity was chosen within ${limitText(UNCLASSIFIED_LIMIT_MS)}`
        : c.respondedAt
          ? `it was not resolved within ${limitText(TIME_LIMITS[c.severity].resolveMs)}`
          : `there was no response within ${limitText(TIME_LIMITS[c.severity].respondMs)}`;
      await notifyUsers(
        tx,
        recipients.map((r) => r.id),
        {
          type: "COMPLAINT_ESCALATED",
          title: `${c.severity ? SEVERITY_LABELS[c.severity] : "Unclassified"} complaint escalated to you: ${c.title}`,
          message: `${c.site.name} · ${c.reference} · it was with ${previous} and ${missed}.${c.severity ? "" : " Please choose its severity."}`,
          link: `/complaints/${c.id}`,
          siteId: c.siteId,
          complaintId: c.id,
        },
        { kind: "COMPLAINT", content: { ...PUSH_TEXTS.escalated, url: `/complaints/${c.id}`, tag: `complaint-${c.id}` } },
      );
      return true;
    }, TX);
    if (ok) moved++;
  }
  return moved;
}

export type TimelineEntry = {
  id: string;
  kind: string;
  text: string;
  remark: string | null;
  at: string;
};

/** The complaint's history (routing, assignment, escalation, respond, resolve, actions) with remarks. */
export async function complaintTimeline(complaintId: string) {
  const [events, actions] = await Promise.all([
    prisma.complaintEvent.findMany({
      where: { complaintId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: { actor: userBrief, toUser: userBrief, fromUser: userBrief },
    }),
    prisma.complaintAction.findMany({ where: { complaintId }, orderBy: { startedAt: "asc" }, include: { startedBy: userBrief } }),
  ]);
  const who = (u: { name: string; role: Role } | null) => (u ? `${u.name} (${ROLE_LABELS[u.role]})` : "the system");
  // Several routing/escalation rows at the same moment become one line.
  const entries: TimelineEntry[] = [];
  for (const e of events) {
    const prev = entries[entries.length - 1];
    const sameBatch = prev && prev.kind === e.kind && (e.kind === "ROUTED" || e.kind === "ESCALATED") && prev.at === e.createdAt.toISOString();
    if (sameBatch && e.toUser) {
      prev.text += `, ${who(e.toUser)}`;
      continue;
    }
    const text =
      e.kind === "ROUTED"
        ? `Sent to ${e.toUser ? who(e.toUser) : "nobody"}`
        : e.kind === "ASSIGNED"
          ? e.actorId === e.toUserId
            ? `${who(e.actor)} took it and set the severity`
            : `${who(e.actor)} assigned it to ${who(e.toUser)}`
          : e.kind === "ESCALATED"
            ? `Time limit missed${e.fromUser ? ` by ${who(e.fromUser)}` : ""}. Moved to ${e.toUser ? who(e.toUser) : `the ${e.stage} step (no active user)`}`
            : e.kind === "RESPONDED"
              ? `${who(e.actor)} responded`
              : e.kind === "RESOLVED"
                ? `${who(e.actor)} resolved it`
                : e.kind === "ACTION_STARTED"
                  ? `${who(e.actor)} started an action`
                  : `${who(e.actor)} stopped the action`;
    entries.push({ id: e.id, kind: e.kind, text, remark: e.remark, at: e.createdAt.toISOString() });
  }
  const actionSeconds = actions.reduce((s, a) => s + (a.seconds ?? 0), 0);
  const running = actions.find((a) => !a.stoppedAt) ?? null;
  return {
    entries: entries.map((e) => ({ ...e, atDisplay: formatKarachi(e.at) })),
    actionSeconds,
    running: running ? { startedById: running.startedById, startedBy: running.startedBy.name, startedAt: running.startedAt.toISOString() } : null,
  };
}

export type ComplaintFilters = {
  status?: string | null;
  siteId?: string | null;
  q?: string | null;
  page?: number | string | null;
  pageSize?: number | string | null;
  /** Only complaints the signed-in user submitted (supervisor "My complaints"). */
  mine?: boolean;
  /** Only complaints the signed-in user (or their role's group) holds right now. */
  withMe?: boolean;
};

export const PAGE_SIZES = [25, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 25;

export function normalizeStatus(s: string | null | undefined): ComplaintStatus | undefined {
  const v = (s ?? "").toUpperCase();
  return v === "OPEN" || v === "RESOLVED" ? v : undefined;
}

export function normalizePageSize(v: unknown): number {
  const n = Number(v);
  return (PAGE_SIZES as readonly number[]).includes(n) ? n : DEFAULT_PAGE_SIZE;
}

/** Open complaints the user holds now: assigned to them, or held by a group they belong to. */
function withMeWhere(user: SessionUser): Prisma.ComplaintWhereInput {
  const pool: Prisma.ComplaintWhereInput[] = [];
  if (user.role === "GM") pool.push({ stage: "GM", assignedToId: null });
  if (user.role === "DIRECTOR") pool.push({ stage: "DIRECTOR", assignedToId: null });
  if (user.role === "SENIOR_MANAGER") pool.push({ stage: "FIRST", assignedToId: null });
  if (user.role === "ADMIN")
    pool.push({ stage: "FIRST", assignedToId: null, category: { in: ["INTERNET_ELECTRICITY", "POWER_OUTAGE", "PRINTER_TONER", "STOCK_SUPPLIES"] } });
  return { status: "OPEN", routed: true, OR: [{ assignedToId: user.id }, ...pool] };
}

/**
 * Search must ignore case on both databases. SQLite LIKE already does (ASCII); PostgreSQL
 * needs ILIKE, i.e. Prisma's `mode: "insensitive"`, which the SQLite client type does not
 * know about, hence the cast.
 */
const textMatchFor = () => (process.env.DATABASE_URL?.startsWith("postgres") ? { mode: "insensitive" } : {}) as object;

/** The caller's scope AND every filter/search term – applied before counting and paging. */
function listWhere(user: SessionUser, filters: ComplaintFilters): Prisma.ComplaintWhereInput {
  const status = normalizeStatus(filters.status);
  const q = filters.q?.trim();
  const textMatch = textMatchFor();
  return {
    AND: [
      complaintScope(user),
      status ? { status } : {},
      // Site filter is only honoured for management; supervisors are pinned to their site by the scope.
      isManagementTeam(user.role) && filters.siteId ? { siteId: filters.siteId } : {},
      filters.mine ? { submittedById: user.id } : {},
      filters.withMe ? withMeWhere(user) : {},
      q
        ? {
            OR: [
              { title: { contains: q, ...textMatch } },
              { reference: { contains: q, ...textMatch } },
              { description: { contains: q, ...textMatch } },
            ],
          }
        : {},
    ],
  };
}

/**
 * Server-side paginated list/search, always intersected with the user's scope.
 * Sort is stable: newest first by the view's timestamp, ties broken by id.
 * A page beyond the end is clamped to the last page.
 */
export async function listComplaints(user: SessionUser, filters: ComplaintFilters = {}) {
  const where = listWhere(user, filters);
  const status = normalizeStatus(filters.status);
  const pageSize = normalizePageSize(filters.pageSize);
  const total = await prisma.complaint.count({ where });
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const requested = Math.floor(Number(filters.page));
  const page = Math.min(Math.max(1, Number.isFinite(requested) ? requested : 1), totalPages);
  const orderBy: Prisma.ComplaintOrderByWithRelationInput[] =
    status === "RESOLVED"
      ? [{ resolvedAt: "desc" }, { id: "desc" }]
      : [{ submittedAt: "desc" }, { id: "desc" }];
  const items = await prisma.complaint.findMany({
    where,
    include: complaintInclude,
    orderBy,
    skip: (page - 1) * pageSize,
    take: pageSize,
  });
  return { items, total, page, pageSize, totalPages };
}

export type ComplaintPage = Awaited<ReturnType<typeof listComplaints>>;

export async function complaintCounts(user: SessionUser, siteId?: string | null, opts: { mine?: boolean } = {}) {
  const where: Prisma.ComplaintWhereInput = {
    AND: [
      complaintScope(user),
      isManagementTeam(user.role) && siteId ? { siteId } : {},
      opts.mine ? { submittedById: user.id } : {},
    ],
  };
  const groups = await prisma.complaint.groupBy({ by: ["status"], where, _count: { _all: true } });
  const get = (s: ComplaintStatus) => groups.find((g) => g.status === s)?._count._all ?? 0;
  return { open: get("OPEN"), resolved: get("RESOLVED") };
}

/** Open complaints the user holds right now (management "With me" count). */
export function withMeCount(user: SessionUser) {
  return prisma.complaint.count({ where: withMeWhere(user) });
}

/** Average resolution time (seconds) of resolved complaints in scope, optionally for one site. */
export async function averageResolutionSeconds(user: SessionUser, siteId?: string | null): Promise<number | null> {
  const r = await prisma.complaint.aggregate({
    where: { AND: [complaintScope(user), { status: "RESOLVED" }, isManagementTeam(user.role) && siteId ? { siteId } : {}] },
    _avg: { resolutionSeconds: true },
  });
  return r._avg.resolutionSeconds === null ? null : Math.round(r._avg.resolutionSeconds);
}

/** Open complaints per site, within what the user may see. */
export async function openCountsBySite(user?: SessionUser) {
  const groups = await prisma.complaint.groupBy({
    by: ["siteId"],
    where: { AND: [{ status: "OPEN" }, user ? complaintScope(user) : {}] },
    _count: { _all: true },
  });
  return new Map(groups.map((g) => [g.siteId, g._count._all]));
}

export function serializeComplaint(c: ComplaintWithRelations) {
  return {
    id: c.id,
    reference: c.reference,
    title: c.title,
    category: c.category,
    supplyType: c.supplyType,
    categoryLabel: categoryLabel(c.category, c.supplyType),
    severity: c.severity,
    description: c.description,
    status: c.status,
    routed: c.routed,
    stage: c.stage,
    assignedTo: c.assignedTo ? { id: c.assignedTo.id, name: c.assignedTo.name, role: c.assignedTo.role } : null,
    deadlineAt: c.deadlineAt?.toISOString() ?? null,
    site: c.site,
    submittedBy: { id: c.submittedBy.id, name: c.submittedBy.name },
    submittedAt: c.submittedAt.toISOString(),
    submittedAtDisplay: formatKarachi(c.submittedAt),
    respondedBy: c.respondedBy ? { id: c.respondedBy.id, name: c.respondedBy.name, role: c.respondedBy.role } : null,
    respondedAt: c.respondedAt?.toISOString() ?? null,
    responseSeconds: c.responseSeconds,
    resolvedBy: c.resolvedBy ? { id: c.resolvedBy.id, name: c.resolvedBy.name, role: c.resolvedBy.role } : null,
    resolvedAt: c.resolvedAt?.toISOString() ?? null,
    resolvedAtDisplay: c.resolvedAt ? formatKarachi(c.resolvedAt) : null,
    resolutionSeconds: c.resolutionSeconds,
    resolutionDisplay: c.resolutionSeconds === null ? null : formatDuration(c.resolutionSeconds),
    resolveSeconds: c.resolveSeconds,
  };
}
