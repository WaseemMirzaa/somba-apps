import { ConnectedSocket, MessageBody, SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';
import { InjectRepository } from '@nestjs/typeorm';
import type { Socket } from 'socket.io';
import { Repository } from 'typeorm';
import { User } from '../database/entities';
import { callerLocale } from '../common/locale';
import { limitSocket } from '../common/socket-limit';
import { HubOpsSettingsService } from '../logistics/hub-ops-settings.service';
import { tierOf } from '../logistics/tiers';
import { IncentivesService, PAY_ADMINS, PayViewer } from './incentives.service';
import { RiderPayoutsService } from './rider-payouts.service';

type AuthedSocket = Socket & { data: { user?: { id: string; role: string; name: string } } };

const ok = <T>(data: T) => ({ ok: true as const, data });
const fail = (error: string) => ({ ok: false as const, error });

const PAY_REFUSED = 'Only finance admins and warehouse managers can see rider pay.';

/**
 * Rider pay on the wire (docs/contracts/rider-incentives.md). Same Socket.IO server as RealtimeGateway, which authenticates the
 * socket. Finance (`admin`, `admin_finance`) approve, pay, void and export; a warehouse manager reads their own warehouse only; every
 * other role is refused. The rider's own `rider:earnings` is answered by RealtimeGateway (it keeps the old name's answer for old apps).
 */
@WebSocketGateway({ cors: { origin: true, credentials: true } })
export class IncentivesGateway {
  constructor(
    private readonly incentives: IncentivesService,
    private readonly riderPayouts: RiderPayoutsService,
    private readonly hubOps: HubOpsSettingsService,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  /** The caller as the pay screens see them: role from the socket, warehouse and tier from the database. */
  private async viewer(client: AuthedSocket): Promise<PayViewer> {
    limitSocket(client);
    const u = client.data?.user;
    if (!u || u.role === 'guest') throw new Error('Sign in to continue.');
    if (PAY_ADMINS.includes(u.role)) return { id: u.id, role: u.role, name: u.name, hubId: null, tier: null };
    if (u.role !== 'warehouse_staff') throw new Error(PAY_REFUSED);
    const row = await this.users.findOne({ where: { id: u.id }, select: ['id', 'hubId', 'warehouseTier', 'active'] });
    if (!row?.hubId || row.active === false) throw new Error('Your account is not linked to a warehouse. Ask an administrator.');
    return { id: u.id, role: u.role, name: u.name, hubId: row.hubId, tier: tierOf(row.warehouseTier) };
  }

  /** `riderPay:list { period?, riderId?, hubId?, status?, cursor?, limit? }`: the riders of a period, or one rider's lines. */
  @SubscribeMessage('riderPay:list')
  async list(@ConnectedSocket() client: AuthedSocket, @MessageBody() body: Record<string, unknown>) {
    try {
      const v = await this.viewer(client);
      return ok(await this.riderPayouts.decorate((await this.incentives.list(v, body ?? {})) as { riders?: { riderId: string }[] }, v));
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  /** `riderPay:approve { ids | period [+ riderId, hubId] }`: pending lines become approved. Finance only. */
  @SubscribeMessage('riderPay:approve')
  async approve(@ConnectedSocket() client: AuthedSocket, @MessageBody() body: Record<string, unknown>) {
    try {
      return ok(await this.incentives.approve(await this.viewer(client), body ?? {}));
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  /** `riderPay:markPaid { ids | period [+ riderId, hubId], reference }`: approved lines become paid; the riders are told. Finance only. */
  @SubscribeMessage('riderPay:markPaid')
  async markPaid(@ConnectedSocket() client: AuthedSocket, @MessageBody() body: Record<string, unknown>) {
    try {
      return ok(await this.incentives.markPaid(await this.viewer(client), body ?? {}));
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  /** `riderPay:void { id | ids, reason }`: finance voids lines with a reason. */
  @SubscribeMessage('riderPay:void')
  async void(@ConnectedSocket() client: AuthedSocket, @MessageBody() body: Record<string, unknown>) {
    try {
      return ok(await this.incentives.voidLines(await this.viewer(client), body ?? {}));
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  /** `riderPay:payMobileMoney { riderId, periodStart? }`: pay a rider's approved lines to their mobile-money number through pawaPay. Finance only. */
  @SubscribeMessage('riderPay:payMobileMoney')
  async payMobileMoney(@ConnectedSocket() client: AuthedSocket, @MessageBody() body: Record<string, unknown>) {
    try {
      return ok(await this.riderPayouts.payMobileMoney(await this.viewer(client), body ?? {}));
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  /** `riderPay:payouts { riderId?, status?, cursor?, limit? }`: the payout history, newest first. Finance only. */
  @SubscribeMessage('riderPay:payouts')
  async payouts(@ConnectedSocket() client: AuthedSocket, @MessageBody() body: Record<string, unknown>) {
    try {
      return ok(await this.riderPayouts.history(await this.viewer(client), body ?? {}));
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  /** `riderPay:payoutAccount { riderId }`: a rider's payout number in full, to edit it. Finance only. */
  @SubscribeMessage('riderPay:payoutAccount')
  async payoutAccount(@ConnectedSocket() client: AuthedSocket, @MessageBody() body: Record<string, unknown>) {
    try {
      return ok(await this.riderPayouts.of(await this.viewer(client), body?.riderId));
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  /** `riderPay:setPayoutAccount { riderId, phone, operator? }`: finance sets (or, with an empty phone, removes) a rider's payout number. */
  @SubscribeMessage('riderPay:setPayoutAccount')
  async setPayoutAccount(@ConnectedSocket() client: AuthedSocket, @MessageBody() body: Record<string, unknown>) {
    try {
      return ok(await this.riderPayouts.setFor(await this.viewer(client), body ?? {}));
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  private rider(client: AuthedSocket): string {
    limitSocket(client);
    const u = client.data?.user;
    if (!u || u.role === 'guest') throw new Error('Sign in to continue.');
    if (u.role !== 'rider') throw new Error('Riders only.');
    return u.id;
  }

  /** `rider:payoutAccount:get`: the rider's own payout number (in full) and network, and whether pawaPay predicts the network. */
  @SubscribeMessage('rider:payoutAccount:get')
  async riderAccountGet(@ConnectedSocket() client: AuthedSocket) {
    try {
      return ok(await this.riderPayouts.own(this.rider(client)));
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  /** `rider:payoutAccount:set { phone, operator? }`: a rider sets their own payout number (an empty phone removes it). */
  @SubscribeMessage('rider:payoutAccount:set')
  async riderAccountSet(@ConnectedSocket() client: AuthedSocket, @MessageBody() body: Record<string, unknown>) {
    try {
      return ok(await this.riderPayouts.setOwn(this.rider(client), body ?? {}));
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  /** `riderPay:export { period?, riderId?, hubId?, status?, locale? }`: `{ filename, csv, rows, truncated }`. */
  @SubscribeMessage('riderPay:export')
  async exportCsv(@ConnectedSocket() client: AuthedSocket, @MessageBody() body: Record<string, unknown>) {
    try {
      const v = await this.viewer(client);
      const locale = await callerLocale(this.users, v.id, body?.locale);
      return ok(await this.incentives.exportCsv(v, body ?? {}, locale));
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  /** `riderPay:hubRates`: the warehouses with their own rate overrides and the platform rates. A manager sees their own warehouse. */
  @SubscribeMessage('riderPay:hubRates')
  async hubRates(@ConnectedSocket() client: AuthedSocket) {
    try {
      return ok(await this.incentives.hubRates(await this.viewer(client)));
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  /** `riderPay:setHubRate { hubId, ratePickupUsd, rateDeliveryUsd }`: a warehouse's own rates (null = the platform rate). Finance only. */
  @SubscribeMessage('riderPay:setHubRate')
  async setHubRate(@ConnectedSocket() client: AuthedSocket, @MessageBody() body: Record<string, unknown>) {
    try {
      const v = await this.viewer(client);
      if (!this.incentives.canManage(v)) throw new Error('Only finance admins can change the rider incentive rates of a warehouse.');
      const patch: Record<string, unknown> = {};
      if (body?.ratePickupUsd !== undefined) patch.ratePickupUsd = body.ratePickupUsd;
      if (body?.rateDeliveryUsd !== undefined) patch.rateDeliveryUsd = body.rateDeliveryUsd;
      await this.hubOps.update({ id: v.id, role: v.role, name: v.name, hubId: null, tier: null }, body?.hubId, patch);
      return ok(await this.incentives.hubRates(v));
    } catch (e) {
      return fail((e as Error).message);
    }
  }
}
