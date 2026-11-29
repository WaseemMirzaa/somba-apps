import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AgedAlert, AuditLog, DeliveryTask, Hub, HubLane, HubOpsSettings, Order, Parcel, ParcelGroupOrder, ParcelScan, OrderItem, Product, RiderShift, RiderVehicle, Seller, TransferRun, User, WarehouseException } from '../database/entities';
import { AddressesModule } from '../addresses/addresses.module';
import { ContentModule } from '../content/content.module';
import { GeoModule } from '../geo/geo.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ProductsModule } from '../products/products.module';
import { TraceModule } from '../trace/trace.module';
import { AgedParcelsService } from './aged-parcels.service';
import { HubOpsSettingsService } from './hub-ops-settings.service';
import { HubsService } from './hubs.service';
import { LanesService } from './lanes.service';
import { LogisticsGateway } from './logistics.gateway';
import { LogisticsService } from './logistics.service';
import { OpsAnalyticsService } from './ops-analytics.service';
import { ParcelsService } from './parcels.service';
import { ReturnTripService } from './return-trip.service';
import { RoutingService } from './routing.service';
import { RunsService } from './runs.service';
import { StaffTierService } from './staff-tier.service';
import { TransfersGateway } from './transfers.gateway';
import { WarehouseOpsGateway } from './warehouse-ops.gateway';
import { WarehouseOpsJob } from './warehouse-ops.job';

/**
 * Area-based routing, the three-leg journey and the warehouse desk. Depends on nothing that depends on it
 * (orders, delivery, warehouse and ops import this module, never the other way round).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([DeliveryTask, Order, OrderItem, Hub, User, Seller, Product, AuditLog, HubLane, TransferRun, WarehouseException, HubOpsSettings, AgedAlert, Parcel, ParcelGroupOrder, ParcelScan, RiderShift, RiderVehicle]),
    ContentModule,
    NotificationsModule,
    ProductsModule,
    AddressesModule,
    GeoModule,
    TraceModule,
  ],
  providers: [RoutingService, LanesService, HubsService, HubOpsSettingsService, ReturnTripService, LogisticsService, ParcelsService, RunsService, StaffTierService, AgedParcelsService, OpsAnalyticsService, WarehouseOpsJob, LogisticsGateway, TransfersGateway, WarehouseOpsGateway],
  exports: [RoutingService, LanesService, HubsService, HubOpsSettingsService, ReturnTripService, LogisticsService, ParcelsService, RunsService, StaffTierService],
})
export class LogisticsModule {}
