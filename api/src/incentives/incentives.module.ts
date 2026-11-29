import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLog, Hub, HubOpsSettings, RiderEarning, Setting, User } from '../database/entities';
import { LogisticsModule } from '../logistics/logistics.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TraceModule } from '../trace/trace.module';
import { IncentivesGateway } from './incentives.gateway';
import { IncentivesService } from './incentives.service';

/**
 * The per-parcel rider incentives (R6 / T2): credits from the trace ledger (`TraceService.onRecorded`), the finance screens' events,
 * and the rider's own `rider:earnings`. Nothing else imports it except the realtime gateway, which answers `rider:earnings`.
 */
@Module({
  imports: [TypeOrmModule.forFeature([RiderEarning, Setting, HubOpsSettings, Hub, User, AuditLog]), TraceModule, NotificationsModule, LogisticsModule],
  providers: [IncentivesService, IncentivesGateway],
  exports: [IncentivesService],
})
export class IncentivesModule {}
