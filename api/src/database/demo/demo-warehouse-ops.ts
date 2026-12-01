import { In } from 'typeorm';
import { AgedAlert, DeliveryTask, SupportTicket, WarehouseBatch } from '../entities';
import { SupportService } from '../../content/support.service';
import { HubOpsSettingsService } from '../../logistics/hub-ops-settings.service';
import { ageHours, ageStart, dueLevels, LAST_LEVEL } from '../../logistics/hub-ops-rules';
import { OPEN_STATUSES, kindLabel } from '../../logistics/leg-rules';
import { NotificationsService } from '../../notifications/notifications.service';
import { log } from './demo-common';
import type { DemoCtx } from './demo-ctx';

/**
 * What the warehouse portal needs to show history and alerts (docs: R8 seed plan, GAP-A2, A3 and A5), all hung on demo accounts,
 * demo orders and the demo warehouse:
 *
 *  - `seedBatches`          one completed batch of Demo Rider in the batch builder's history
 *  - `seedWarehouseTickets` two support tickets from warehouse staff (one waiting, one answered)
 *  - `seedAgedAlerts`       the aged-parcel alert rows of the demo's open legs, told to demo staff only (runs LAST)
 *
 * Each step looks at what exists first and does nothing on a second run.
 */

const H = 3_600_000;
const D = 86_400_000;
const MIN = 60_000;

export interface WarehouseOpsReport {
  batches: number;
  tickets: number;
  alertsClaimed: number;
  alertsTold: number;
}

export async function seedWarehouseOps(ctx: DemoCtx): Promise<WarehouseOpsReport> {
  const batches = await seedBatches(ctx);
  const tickets = await seedWarehouseTickets(ctx);
  const aged = await seedAgedAlerts(ctx);
  log(`✓ warehouse ops: ${batches} batch(es), ${tickets} warehouse ticket(s), ${aged.claimed} aged-alert level(s) claimed (${aged.told} parcel(s) announced to demo staff only)`);
  return { batches, tickets, alertsClaimed: aged.claimed, alertsTold: aged.told };
}

// ─────────────────────────────────────────────────────────────────────────────────
// GAP-A2: batch history
// ─────────────────────────────────────────────────────────────────────────────────

/** Small, stable, per-id pseudo random number in [0, 1): the same hash `demo-rider-milestone.ts` uses to hand legs to Demo Rider Two. */
function unit(id: string, salt = ''): number {
  let h = 2166136261;
  for (const c of id + salt) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 100000) / 100000;
}

/**
 * One finished batch of Demo Rider at Entrepôt Kinshasa, written directly (the service would re-assign live legs): the three oldest
 * delivered legs of demo orders from 30 hours to 4 days ago that are in no batch. A leg the rider milestone would hand to Demo Rider
 * Two later (`unit(id, 'share') < 0.35`) is skipped, so the batch keeps its rider.
 */
async function seedBatches(ctx: DemoCtx): Promise<number> {
  const { ds } = ctx;
  const rider = ctx.users.get('rider')!;
  const repo = ds.getRepository(WarehouseBatch);
  if (await repo.findOne({ where: { riderId: rider.id } })) return 0;
  const demoIds = [...ctx.users.values()].map((u) => u.id);
  const inBatch = new Set<string>();
  for (const b of await repo.find()) for (const id of safeIds(b.taskIds)) inBatch.add(id);
  const rows: DeliveryTask[] = await ds.query(
    `SELECT t.* FROM delivery_tasks t JOIN orders o ON o.id = t.orderId
     WHERE t.riderId = ? AND t.kind = 'delivery' AND t.status = 'delivered' AND t.deliveredAt BETWEEN ? AND ?
       AND t.disputeId IS NULL AND t.replacementId IS NULL AND t.exchangeId IS NULL AND t.runId IS NULL
       AND o.customerId IN (${demoIds.map(() => '?').join(',')})
     ORDER BY t.deliveredAt ASC`,
    [rider.id, new Date(Date.now() - 4 * D), new Date(Date.now() - 30 * H), ...demoIds],
  );
  const picked = rows.filter((t) => !inBatch.has(t.id) && unit(t.id, 'share') >= 0.35).slice(0, 3);
  if (picked.length < 3) {
    log(`! batch history: only ${picked.length} delivered leg(s) of Demo Rider fit (30 h to 4 days old, in no batch): no batch written`);
    return 0;
  }
  const first = Math.min(...picked.map((t) => new Date(t.pickedUpAt ?? t.deliveredAt ?? Date.now()).getTime()));
  const createdAt = new Date(first - 20 * MIN);
  const saved = await repo.save(
    repo.create({
      reference: `BATCH-${String(createdAt.getTime()).slice(-6)}`,
      hubId: ctx.mainHub.id,
      riderId: rider.id,
      riderName: rider.name,
      taskIds: JSON.stringify(picked.map((t) => t.id)),
      status: 'completed',
    }),
  );
  await ds.query('UPDATE warehouse_batches SET createdAt = ? WHERE id = ?', [createdAt, saved.id]);
  return 1;
}

const safeIds = (raw: string | null | undefined): string[] => {
  try {
    const v = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

// ─────────────────────────────────────────────────────────────────────────────────
// GAP-A5: tickets from warehouse staff
// ─────────────────────────────────────────────────────────────────────────────────

/** Through `SupportService`, dated like the customers' tickets of `demo-engagement.ts` (the agent's answer an hour after the question). */
async function seedWarehouseTickets(ctx: DemoCtx): Promise<number> {
  const { ds } = ctx;
  const support = ctx.app.get(SupportService);
  const repo = ds.getRepository(SupportTicket);
  const agentUser = ctx.users.get('admin.support')!;
  const agent = { id: agentUser.id, name: agentUser.name, role: agentUser.role as string };
  let made = 0;
  const open = async (
    key: string,
    subject: string,
    message: string,
    category: string,
    answer: string | null,
    agoH: number,
  ): Promise<void> => {
    const u = ctx.users.get(key)!;
    if (await repo.findOne({ where: { userId: u.id, subject } })) return;
    const t = await support.open({ id: u.id, name: u.name, role: u.role }, { subject, message, category });
    if (answer) await support.reply(t.id, agent, answer);
    // Date the whole thread: the opening message `agoH` ago, the answer an hour later.
    const sec = Math.round((new Date(t.createdAt).getTime() - (Date.now() - agoH * H)) / 1000);
    await ds.query(
      `UPDATE support_tickets SET createdAt = DATE_SUB(createdAt, INTERVAL ${sec} SECOND), updatedAt = DATE_SUB(updatedAt, INTERVAL ${sec} SECOND) WHERE id = ?`,
      [t.id],
    );
    await ds.query(`UPDATE support_messages SET createdAt = DATE_SUB(createdAt, INTERVAL ${sec} SECOND) WHERE ticketId = ?`, [t.id]);
    await ds.query('UPDATE notifications SET createdAt = DATE_SUB(createdAt, INTERVAL ? SECOND) WHERE entityId = ?', [sec, t.id]);
    if (answer) {
      await ds.query('UPDATE support_messages SET createdAt = DATE_ADD(createdAt, INTERVAL 1 HOUR) WHERE ticketId = ? AND fromId = ?', [t.id, agent.id]);
      await ds.query('UPDATE support_tickets SET updatedAt = DATE_ADD(updatedAt, INTERVAL 1 HOUR) WHERE id = ?', [t.id]);
      await ds.query("UPDATE notifications SET createdAt = DATE_ADD(createdAt, INTERVAL 1 HOUR) WHERE entityId = ? AND userId = ? AND title = 'Support reply'", [t.id, u.id]);
    }
    made++;
  };
  // Waiting for an answer.
  await open(
    'warehouse.supervisor',
    'Label printer at the desk is offline',
    'The label printer at the receiving desk shows offline since this morning. We print labels from the manager’s laptop for now.',
    'equipment',
    null,
    6,
  );
  // Answered by support (the ticket is "pending": waiting for the warehouse).
  await open(
    'warehouse.maluku',
    'Box arrived with a torn label',
    'One box of the last run from Kinshasa arrived with a torn label. Can we receive it?',
    'operations',
    'Yes: mark it scanned by hand with the reason, the audit log keeps it. We send new labels with the next run.',
    30,
  );
  return made;
}

// ─────────────────────────────────────────────────────────────────────────────────
// GAP-A3: aged-parcel alerts, demo only
// ─────────────────────────────────────────────────────────────────────────────────

/**
 * For every OPEN leg of a demo order: claim all three alert levels (rows in `aged_alerts`), and tell the demo staff of its warehouse
 * about the highest level already due. Levels not yet due are claimed on purpose: demo parcels must never page real admins.
 * The platform's sweep (`AgedParcelsService.sweep`) only alerts a level nobody holds, so after this it has nothing to say about a demo
 * parcel; level 3 would otherwise escalate to every real administrator. Demo orders a tester places later are not covered.
 *
 * Idempotent through the unique (taskId, level) index: a level that exists is never inserted or announced again.
 * Must run last of the warehouse steps, so every leg the seed made already has its dates.
 */
async function seedAgedAlerts(ctx: DemoCtx): Promise<{ claimed: number; told: number }> {
  const { ds } = ctx;
  const ops = ctx.app.get(HubOpsSettingsService);
  const notices = ctx.app.get(NotificationsService);
  const alerts = ds.getRepository(AgedAlert);
  const demoIds = [...ctx.users.values()].map((u) => u.id);
  const orderIds: string[] = [];
  for (let i = 0; i < demoIds.length; i += 300) {
    const part = demoIds.slice(i, i + 300);
    for (const r of await ds.query(`SELECT id FROM orders WHERE customerId IN (${part.map(() => '?').join(',')})`, part)) orderIds.push(r.id);
  }
  const tasks: DeliveryTask[] = [];
  for (let i = 0; i < orderIds.length; i += 300)
    tasks.push(...(await ds.getRepository(DeliveryTask).find({ where: { orderId: In(orderIds.slice(i, i + 300)), status: In([...OPEN_STATUSES]) } })));
  const key = (k: string) => ctx.users.get(k)!;
  const staffOf = (hubId: string | null, level: number): string[] => {
    if (hubId === ctx.mainHub.id) return level >= LAST_LEVEL ? [key('warehouse.manager').id] : [key('warehouse.supervisor').id];
    if (hubId === ctx.demoHub.id) return [key('warehouse.maluku').id];
    return [];
  };
  const adminsOf = (level: number): string[] => (level >= LAST_LEVEL ? [key('admin.operations').id, key('admin.super').id] : []);
  let claimed = 0;
  let told = 0;
  const now = new Date();
  for (const task of tasks) {
    const levels = (await ops.ops(task.hubId)).agedLevels;
    const start = ageStart(task);
    const age = ageHours(start, now);
    const due = dueLevels(age, levels);
    const inserted = new Set<number>();
    // Every level is claimed, due or not (see the function comment).
    for (const level of [1, 2, 3]) {
      try {
        await alerts.insert({ taskId: task.id, hubId: task.hubId ?? null, level, ageHours: Math.round(age * 10) / 10, notified: 0 });
        inserted.add(level);
        claimed++;
        // The alert went out when the level became due (not when the seed ran).
        const when = new Date(Math.min(now.getTime(), start.getTime() + levels[level - 1] * H));
        await ds.query('UPDATE aged_alerts SET createdAt = ? WHERE taskId = ? AND level = ?', [when, task.id, level]);
      } catch (e) {
        if (!/UNIQUE|Duplicate entry|ER_DUP_ENTRY|SQLITE_CONSTRAINT/i.test(String((e as Error)?.message ?? e)) && (e as { code?: string })?.code !== 'ER_DUP_ENTRY') throw e;
      }
    }
    const top = due.length ? Math.max(...due) : 0;
    if (!top || !inserted.has(top)) continue;
    // Exactly the notice `AgedParcelsService.tell` writes, to demo accounts only (never `toAdmins`).
    const hours = Math.floor(age);
    const what = kindLabel(task.kind);
    const last = top >= LAST_LEVEL;
    const ids = [...new Set([...staffOf(task.hubId, top), ...adminsOf(top)])];
    if (!ids.length) continue;
    await notices.toUsers(ids, {
      title: last ? 'Parcel escalated' : 'Aged parcel',
      body: last ? `${task.orderReference}: ${what} has been open for ${hours} hours and needs a decision.` : `${task.orderReference}: ${what} has been open for ${hours} hours.`,
      type: 'task',
      entityId: task.id,
      extra: { orderId: task.orderId, kind: task.kind, agedLevel: String(top) },
    });
    await alerts.update({ taskId: task.id, level: top }, { notified: ids.length });
    const when = new Date(Math.min(now.getTime(), start.getTime() + levels[top - 1] * H));
    await ds.query(
      `UPDATE notifications SET createdAt = ? WHERE entityId = ? AND title IN ('Aged parcel', 'Parcel escalated') AND userId IN (${ids.map(() => '?').join(',')})`,
      [when, task.id, ...ids],
    );
    told++;
  }
  return { claimed, told };
}
