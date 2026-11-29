import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { GLOBAL_THROTTLE_LIMIT, THROTTLE_WINDOW_MS } from './auth/throttle';
import { AppController } from './app.controller';
import configuration from './config/configuration';
import { CryptoModule } from './common/crypto/crypto.module';
import { ErrorFrFilter } from './common/error-fr.filter';
import { DatabaseModule } from './database/database.module';
import { RealtimeCoreModule } from './realtime/realtime-core.module';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { ProductsModule } from './products/products.module';
import { OrdersModule } from './orders/orders.module';
import { DeliveryModule } from './delivery/delivery.module';
import { DeliveryProofModule } from './delivery-proof/delivery-proof.module';
import { NotificationsModule } from './notifications/notifications.module';
import { WalletModule } from './wallet/wallet.module';
import { PaymentsModule } from './payments/payments.module';
import { PayoutsModule } from './payouts/payouts.module';
import { DisputesModule } from './disputes/disputes.module';
import { CatalogModule } from './catalog/catalog.module';
import { AddressesModule } from './addresses/addresses.module';
import { ContentModule } from './content/content.module';
import { OpsModule } from './ops/ops.module';
import { WarehouseModule } from './warehouse/warehouse.module';
import { ShiftsModule } from './shifts/shifts.module';
import { TraceModule } from './trace/trace.module';
import { IncentivesModule } from './incentives/incentives.module';
import { LogisticsModule } from './logistics/logistics.module';
import { GeoModule } from './geo/geo.module';
import { FlowsModule } from './flows/flows.module';
import { MessagingModule } from './messaging/messaging.module';
import { UploadsModule } from './uploads/uploads.module';
import { CartModule } from './cart/cart.module';
import { SearchModule } from './search/search.module';
import { AfterSaleModule } from './after-sale/after-sale.module';
import { FollowsModule } from './follows/follows.module';
import { RealtimeModule } from './realtime/realtime.module';
import { CommerceModule } from './products/commerce.module';
import { FinanceModule } from './finance/finance.module';
import { InventoryModule } from './inventory/inventory.module';
import { WarehouseStockModule } from './inventory/warehouse-stock.module';
import { TranslationModule } from './translation/translation.module';
import { SellerPlatformModule } from './sellers/seller-platform.module';
import { RiderComplianceModule } from './rider-compliance/rider-compliance.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
    }),
    // Rate-limit the REST auth endpoints (30 requests / minute / IP); /auth/refresh has its own higher limit.
    ThrottlerModule.forRoot([{ ttl: THROTTLE_WINDOW_MS, limit: GLOBAL_THROTTLE_LIMIT }]),
    CryptoModule,
    RealtimeCoreModule,
    DatabaseModule,
    TranslationModule,
    UsersModule,
    AuthModule,
    ProductsModule,
    OrdersModule,
    DeliveryModule,
    DeliveryProofModule,
    NotificationsModule,
    WalletModule,
    PaymentsModule,
    PayoutsModule,
    DisputesModule,
    CatalogModule,
    AddressesModule,
    ContentModule,
    OpsModule,
    WarehouseModule,
    ShiftsModule,
    TraceModule,
    IncentivesModule,
    GeoModule,
    LogisticsModule,
    FlowsModule,
    MessagingModule,
    UploadsModule,
    CartModule,
    SearchModule,
    InventoryModule,
    WarehouseStockModule,
    FinanceModule,
    CommerceModule,
    SellerPlatformModule,
    RiderComplianceModule,
    AfterSaleModule,
    FollowsModule,
    RealtimeModule,
  ],
  controllers: [AppController],
  providers: [
    // HTTP error bodies gain `messageFr` (docs/contracts/error-text.md). Socket acks gain `errorFr` in SocketIoAdapter.bindMessageHandlers.
    { provide: APP_FILTER, useClass: ErrorFrFilter },
  ],
})
export class AppModule {}
