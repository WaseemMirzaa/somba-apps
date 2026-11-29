import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLog, Hub, HubOpsSettings, RiderEarning, RiderPayout, Setting, User } from '../database/entities';
import { LogisticsModule } from '../logistics/logistics.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentsModule } from '../payments/payments.module';
import { TraceModule } from '../trace/trace.module';
import { IncentivesGateway } from './incentives.gateway';
import { IncentivesService } from './incentives.service';
import { RiderPayoutsService } from './rider-payouts.service';

/**
 * The per-parcel rider incentives (R6 / T2): credits from the trace ledger (`TraceService.onRecorded`), the finance screens' events,
 * the rider's own `rider:earnings`, and the rider payouts by mobile money through pawaPay (R7 / F3). Nothing else imports it except the realtime gateway, which answers `rider:earnings`.
 */
@Module({
  imports: [TypeOrmModule.forFeature([RiderEarning, RiderPayout, Setting, HubOpsSettings, Hub, User, AuditLog]), TraceModule, NotificationsModule, LogisticsModule, PaymentsModule],
  providers: [IncentivesService, RiderPayoutsService, IncentivesGateway],
  exports: [IncentivesService, RiderPayoutsService],
})
export class IncentivesModule {}
