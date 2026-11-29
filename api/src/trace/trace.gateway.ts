import { ConnectedSocket, MessageBody, SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';
import { InjectRepository } from '@nestjs/typeorm';
import type { Socket } from 'socket.io';
import { Repository } from 'typeorm';
import { User } from '../database/entities';
import { callerLocale } from '../common/locale';
import { limitSocket } from '../common/socket-limit';
import { DESK_ADMINS_ONLY, isDeskAdmin, tierOf } from '../logistics/tiers';
import { PositionService } from './position.service';
import { TraceService } from './trace.service';
import type { TraceQuery, TraceViewer } from './trace.service';

type AuthedSocket = Socket & { data: { user?: { id: string; role: string; name: string } } };

const ok = <T>(data: T) => ({ ok: true as const, data });
const fail = (error: string) => ({ ok: false as const, error });

/**
 * The trace ledger and the rider's position on the wire (docs/contracts/rider-trace.md). Same Socket.IO server as
 * RealtimeGateway, which authenticates the socket and sets `client.data.user`. A rider only ever reaches their OWN rows (the id
 * always comes from the socket); staff are limited to their warehouse and tier by {@link TraceService}.
 */
@WebSocketGateway({ cors: { origin: true, credentials: true } })
export class TraceGateway {
  constructor(
    private readonly trace: TraceService,
    private readonly positions: PositionService,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  private rider(client: AuthedSocket): string {
    limitSocket(client);
    const u = client.data?.user;
    if (!u || u.role !== 'rider') throw new Error('Riders only.');
    return u.id;
  }

  /** The caller as the staff pages see them: role from the socket, warehouse and tier from the database (they can change while connected). */
  private async viewer(client: AuthedSocket): Promise<TraceViewer> {
    limitSocket(client);
    const u = client.data?.user;
    if (!u || u.role === 'guest') throw new Error('Sign in to continue.');
    if (u.role.startsWith('admin')) {
      if (!isDeskAdmin(u.role)) throw new Error(DESK_ADMINS_ONLY);
      return { id: u.id, role: u.role, hubId: null, tier: null };
    }
    if (u.role !== 'warehouse_staff') throw new Error('Staff only.');
    const row = await this.users.findOne({ where: { id: u.id }, select: ['id', 'hubId', 'warehouseTier', 'active'] });
    if (!row?.hubId || row.active === false) throw new Error('Your account is not linked to a warehouse. Ask an administrator.');
    return { id: u.id, role: u.role, hubId: row.hubId, tier: tierOf(row.warehouseTier) };
  }

  /**
   * `trace:list { taskId | orderId | riderId + from + to, cursor?, limit?, types?, order? }`: `{ items, nextCursor }`.
   * A task or an order reads oldest first, a rider newest first (`order` overrides). Admins of the desk and the staff of the warehouse.
   */
  @SubscribeMessage('trace:list')
  async list(@ConnectedSocket() client: AuthedSocket, @MessageBody() body: TraceQuery) {
    try {
      return ok(await this.trace.list(await this.viewer(client), body ?? {}));
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  /** `trace:export { riderId, from, to, locale? }`: `{ filename, csv, rows, truncated }`, for supervisors, managers and the desk admins. */
  @SubscribeMessage('trace:export')
  async exportCsv(@ConnectedSocket() client: AuthedSocket, @MessageBody() body: TraceQuery & { locale?: string }) {
    try {
      const viewer = await this.viewer(client);
      const locale = await callerLocale(this.users, viewer.id, body?.locale);
      return ok(await this.trace.exportRider(viewer, body ?? {}, locale));
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  /** `rider:history { from?, to?, cursor?, limit?, types? }`: the rider's own rows, newest first. */
  @SubscribeMessage('rider:history')
  async history(@ConnectedSocket() client: AuthedSocket, @MessageBody() body: TraceQuery) {
    try {
      return ok(await this.trace.history(this.rider(client), body ?? {}));
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  /**
   * `rider:position { lat, lng }`: the app of a clocked-in rider reports where they are, with or without an open task.
   * Answers `{ recorded: true }` or `{ recorded: false, reason }` (`throttled`, `off_shift`, `break`, `invalid`): a refused report
   * is not an error the rider should see.
   */
  @SubscribeMessage('rider:position')
  async position(@ConnectedSocket() client: AuthedSocket, @MessageBody() body: { lat?: unknown; lng?: unknown }) {
    try {
      return ok(await this.positions.record(this.rider(client), body?.lat, body?.lng, { needShift: true }));
    } catch (e) {
      return fail((e as Error).message);
    }
  }
}
