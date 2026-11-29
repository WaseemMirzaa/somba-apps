import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../database/entities';
import { ShiftService } from '../shifts/shift.service';
import { validPosition, shouldStore } from './position';

export type PositionResult =
  | { recorded: true }
  | { recorded: false; reason: 'invalid' | 'throttled' | 'off_shift' | 'break' | 'not_rider' };

/**
 * A rider's last known position (`users.lastLat`, `lastLng`, `lastPositionAt`). Two writers feed it: the live position of an
 * open task (`delivery:location`, which needs no shift) and the periodic `rider:position` of a rider who is clocked in and has
 * no task open. Database writes are throttled (at most one per 15 seconds unless the rider moved 30 metres), so a phone that
 * reports every few seconds costs one read per report and a write now and then. Never throws.
 */
@Injectable()
export class PositionService {
  private readonly logger = new Logger(PositionService.name);

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly shifts: ShiftService,
  ) {}

  /**
   * Store the position of a rider. `needShift` (the `rider:position` event): refused unless the rider is on shift (not off, not on
   * a break). The task path passes `false`: a rider moving a parcel is working, whatever the shift says.
   */
  async record(riderId: string, lat: unknown, lng: unknown, opts: { needShift: boolean; now?: Date }): Promise<PositionResult> {
    try {
      const now = opts.now ?? new Date();
      const point = validPosition(lat, lng);
      if (!point) return { recorded: false, reason: 'invalid' };
      const u = await this.users.findOne({ where: { id: riderId }, select: { id: true, role: true, active: true, lastLat: true, lastLng: true, lastPositionAt: true } });
      if (!u || u.role !== 'rider' || u.active === false) return { recorded: false, reason: 'not_rider' };
      if (!shouldStore({ lat: u.lastLat, lng: u.lastLng, at: u.lastPositionAt }, point, now)) return { recorded: false, reason: 'throttled' };
      if (opts.needShift) {
        const status = await this.shifts.statusOf(riderId, now);
        if (status !== 'on') return { recorded: false, reason: status === 'break' ? 'break' : 'off_shift' };
      }
      await this.users.update({ id: riderId }, { lastLat: point.lat, lastLng: point.lng, lastPositionAt: now });
      return { recorded: true };
    } catch (e) {
      this.logger.warn(`position of ${riderId} not stored: ${(e as Error).message}`);
      return { recorded: false, reason: 'invalid' };
    }
  }
}
