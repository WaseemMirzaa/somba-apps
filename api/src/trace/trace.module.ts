import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DeliveryTask, DeliveryTaskEvent, Parcel, ParcelGroupOrder, User } from '../database/entities';
import { ShiftsModule } from '../shifts/shifts.module';
import { PositionService } from './position.service';
import { TraceGateway } from './trace.gateway';
import { TraceService } from './trace.service';

/**
 * The trace ledger (`delivery_task_events`) and the rider's last position. Depends on nothing of logistics, orders, payments or
 * delivery, so all of them can import it (and write to the ledger) without a cycle.
 */
@Module({
  imports: [TypeOrmModule.forFeature([DeliveryTaskEvent, DeliveryTask, User, Parcel, ParcelGroupOrder]), ShiftsModule],
  providers: [TraceService, PositionService, TraceGateway],
  exports: [TraceService, PositionService],
})
export class TraceModule {}
