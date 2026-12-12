import { StaffConfirmCodeController } from './staff-confirm-code.controller.js';
import { StaffConfirmCodeService } from './staff-confirm-code.service.js';
import { CloudSupportService } from './cloud-support.service.js';
import { CheckinRehearsalController } from './checkin-rehearsal.controller.js';
import { CheckinRehearsalService } from './checkin-rehearsal.service.js';
import { AdminSupportController, CloudSupportController } from './cloud-support.controller.js';
import { CloudContentService } from './cloud-content.service.js';
import { AdminPartnersController } from './admin-partners.controller.js';
import { AdminContentController } from './admin-content.controller.js';
import { AdminOverviewController } from './admin-overview.controller.js';
import { AdminFleetController } from './admin-fleet.controller.js';
import { AdminDriverInvitationController, DriverInvitationController } from './driver-invitation.controller.js';
import { DriverInvitationService } from './driver-invitation.service.js';
import { AdminBusCareController } from './admin-bus-care.controller.js';
import { CloudAftersalesRecoveryService } from './cloud-aftersales-recovery.service.js';
import { CloudBusIncidentService } from './cloud-bus-incident.service.js';
import { CloudBusRebookingService } from './cloud-bus-rebooking.service.js';
import { CloudBusCareService } from './cloud-bus-care.service.js';
import { WebAdminProvisioning } from './web-admin-provisioning.js';
import { IdentityVerificationController } from './identity-verification.controller.js';
import { IdentityVerificationService } from './identity-verification.service.js';
import { TencentIdentityClient } from './tencent-identity-client.js';
import { CloudTicketNotificationsService } from './cloud-ticket-notifications.service.js';
import { CloudRefundSettlementService } from './cloud-refund-settlement.service.js';
import { CloudTicketStore } from './cloud-ticket-store.js';
import { CloudWechatGateway } from './cloud-wechat-gateway.js';
import { CloudBusPaymentsService } from './cloud-bus-payments.service.js';
import { CloudBusRefundsService } from './cloud-bus-refunds.service.js';
import { CloudBusTicketsService } from './cloud-bus-tickets.service.js';
import { CloudCheckinService } from './cloud-checkin.service.js';
import { CloudTicketNotificationsController } from './cloud-ticket-notifications.controller.js';
import { CloudTicketRecoveryService } from './cloud-ticket-recovery.service.js';
import { BusCareService } from './bus-care.service.js';
import { BusCareController } from './bus-care.controller.js';
import { BusRebookingService } from './bus-rebooking.service.js';
import { BusRebookingController } from './bus-rebooking.controller.js';
import { SubscriptionsService } from './subscriptions.service.js';
import { TripChangeWorkflowService } from './trip-change-workflow.service.js';
import { TripChangeWorkflowController } from './trip-change-workflow.controller.js';
import { SubscriptionsController } from './subscriptions.controller.js';
import { CloudTravellersService } from './cloud-travellers.service.js';
import { CloudBusOrdersService } from './cloud-bus-orders.service.js';
import { TripSuspensionsService } from './trip-suspensions.service.js';
import { TripSuspensionsController } from './trip-suspensions.controller.js';
import { Module } from '@nestjs/common';
import { AdminAuthController } from './admin-auth.controller.js';
import { AdminAuthService } from './admin-auth.service.js';
import { AdminBusinessController } from './admin-business.controller.js';
import { AdminTripSuspensionController } from './admin-trip-suspension.controller.js';
import { AdminTripCheckinController } from './admin-trip-checkin.controller.js';
import { CloudTripSuspensionService } from './cloud-trip-suspension.service.js';
import { AdminCatalogService } from './admin-catalog.service.js';
import { AdminOrdersService } from './admin-orders.service.js';
import { AdminRefundsService } from './admin-refunds.service.js';
import { OperationsService } from './operations.service.js';
import { OperationsController } from './operations.controller.js';
import { FulfillmentService } from './fulfillment.service.js';
import { FulfillmentController } from './fulfillment.controller.js';
import { FinanceService } from './finance.service.js';
import { FinanceController } from './finance.controller.js';
import { AdminUsersController } from './admin-users.controller.js';
import { AdminUsersService } from './admin-users.service.js';
import { MiniManagementController } from './mini-management.controller.js';
import { DatabaseService } from './database.service.js';
import { HealthController } from './health.controller.js';
import { AuthService } from './auth.service.js';
import { AuthController } from './auth.controller.js';
import { WorkbenchController } from './workbench.controller.js';
import { CatalogService } from './catalog.service.js';
import { CloudCatalogService } from './cloud-catalog.service.js';
import { CatalogController } from './catalog.controller.js';
import { BusOrdersService } from './bus-orders.service.js';
import { BusOrdersController } from './bus-orders.controller.js';
import { TravellersService } from './travellers.service.js';
import { TravellersController } from './travellers.controller.js';
import { LocalPaymentGateway } from './payment-gateway.js';
import { BusPaymentsService } from './bus-payments.service.js';
import { BusPaymentsController } from './bus-payments.controller.js';
import { DispatchService } from './dispatch.service.js';
import { DispatchController } from './dispatch.controller.js';
import { BusTicketsService } from './bus-tickets.service.js';
import { BusTicketsController } from './bus-tickets.controller.js';
import { CheckinService } from './checkin.service.js';
import { CheckinController } from './checkin.controller.js';
import { BusRefundsController } from './bus-refunds.controller.js';
import { BusRefundsService } from './bus-refunds.service.js';
import { LocalRefundGateway } from './refund-gateway.js';
import { TicketCorrectionsService } from './ticket-corrections.service.js';
import { TicketCorrectionsController } from './ticket-corrections.controller.js';
@Module({
  controllers: [
    AdminPartnersController,
    AdminSupportController, CloudSupportController,AdminContentController,
    CheckinRehearsalController,
    AdminOverviewController, AdminFleetController,
    AdminUsersController,
    MiniManagementController,
    AdminDriverInvitationController, DriverInvitationController, AdminBusinessController,
    AdminTripSuspensionController,
    AdminTripCheckinController,
    AdminAuthController,
    StaffConfirmCodeController,
    IdentityVerificationController,
    AdminBusCareController,
    CloudTicketNotificationsController,
    BusCareController,
    BusRebookingController,
    TripChangeWorkflowController,
    SubscriptionsController,
    OperationsController,
    FulfillmentController,
    FinanceController,
    TripSuspensionsController,
    HealthController,
    AuthController,
    WorkbenchController,
    CatalogController,
    BusOrdersController,
    TravellersController,
    BusPaymentsController,
    DispatchController,
    BusTicketsController,
    CheckinController,
    BusRefundsController,
    TicketCorrectionsController,
  ], providers: [CloudSupportService,CloudContentService,
    CheckinRehearsalService,
    CloudTripSuspensionService,
    AdminUsersService,
    DriverInvitationService, AdminCatalogService, AdminOrdersService, AdminRefundsService,
    AdminAuthService, WebAdminProvisioning,
    StaffConfirmCodeService,
    IdentityVerificationService, TencentIdentityClient,
    CloudAftersalesRecoveryService, CloudBusIncidentService, CloudBusRebookingService, CloudBusCareService, CloudTicketNotificationsService, CloudRefundSettlementService, CloudTicketStore, CloudWechatGateway, CloudBusPaymentsService, CloudBusRefundsService, CloudBusTicketsService, CloudCheckinService, CloudTicketRecoveryService, BusCareService, BusRebookingService, TripChangeWorkflowService, SubscriptionsService, CloudBusOrdersService, CloudTravellersService, CloudCatalogService, OperationsService, FulfillmentService, FinanceService, TripSuspensionsService, DatabaseService, AuthService, CatalogService, BusOrdersService, TravellersService, LocalPaymentGateway, BusPaymentsService, DispatchService, BusTicketsService, CheckinService, BusRefundsService, LocalRefundGateway, TicketCorrectionsService
  ]
})
export class AppModule {
}
