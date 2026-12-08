import { Body, Controller, Get, HttpCode, Header, Param, Post, Query, Req, UseFilters } from '@nestjs/common';
import type { AdminRequest } from './admin-http.js';
import { AdminBusinessErrors } from './admin-business-errors.js';
import { AdminCatalogService } from './admin-catalog.service.js';
import { AdminOrdersService } from './admin-orders.service.js';
import { AdminRefundsService } from './admin-refunds.service.js';

@Controller('admin')
@UseFilters(AdminBusinessErrors)
export class AdminBusinessController {
  constructor(private readonly catalog: AdminCatalogService, private readonly orders: AdminOrdersService,
    private readonly refunds: AdminRefundsService) {}

  @Get('catalog')
  @Header('Cache-Control', 'no-store')
  overview(@Req() req: AdminRequest) { return this.catalog.overview(req); }

  @Post('catalog/sale-settings')
  @Header('Cache-Control', 'no-store')
  saveSaleSettings(@Req() req: AdminRequest, @Body() body: unknown) {
    return this.catalog.saveSaleSettings(req, body);
  }

  @Get('catalog/trips/:id/impact')
  @Header('Cache-Control', 'no-store')
  impact(@Req() req: AdminRequest, @Param('id') id: string, @Query('version') version: unknown) {
    return this.catalog.impact(req, id, version);
  }

  @Get('catalog/results/:key')
  @Header('Cache-Control', 'no-store')
  result(@Req() req: AdminRequest, @Param('key') key: string, @Query('kind') kind: string, @Query('target') target: string,
    @Query('action') action?: string) {
    return this.catalog.result(req, key, kind, target, action);
  }

  @Post('catalog/import/:kind')
  @Header('Cache-Control', 'no-store')
  importFile(@Req() req: AdminRequest, @Param('kind') kind: string, @Body() body: unknown) {
    return this.catalog.importFile(req, kind, body);
  }

  @Post('catalog/schedule/preview')
  @Header('Cache-Control', 'no-store')
  schedulePreview(@Req() req: AdminRequest, @Body() body: unknown) {
    return this.catalog.schedulePreview(req, body);
  }

  @Post('catalog/schedule/publish')
  @Header('Cache-Control', 'no-store')
  schedulePublish(@Req() req: AdminRequest, @Body() body: unknown) {
    return this.catalog.schedulePublish(req, body);
  }

  @Get('catalog/schedule/results/:key')
  @Header('Cache-Control', 'no-store')
  scheduleResult(@Req() req: AdminRequest, @Param('key') key: string) {
    return this.catalog.scheduleResult(req, key);
  }

  @Post('catalog/stations/:id/delete')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  deleteStation(@Req() req: AdminRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.catalog.deleteStation(req, id, body);
  }

  @Post('catalog/routes/:id/delete')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  deleteRoute(@Req() req: AdminRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.catalog.deleteRoute(req, id, body);
  }

  @Post('catalog/trips/:id/delete')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  deleteTrip(@Req() req: AdminRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.catalog.deleteTrip(req, id, body);
  }

  @Post('catalog/:kind')
  @Header('Cache-Control', 'no-store')
  create(@Req() req: AdminRequest, @Param('kind') kind: string, @Body() body: unknown) {
    return this.catalog.save(req, kind, undefined, body);
  }

  @Post('catalog/:kind/:id')
  @Header('Cache-Control', 'no-store')
  save(@Req() req: AdminRequest, @Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown) {
    return this.catalog.save(req, kind, id, body);
  }

  @Get('orders')
  @Header('Cache-Control', 'no-store')
  list(@Req() req: AdminRequest, @Query() query: unknown) { return this.orders.list(req, query); }

  @Get('orders/trip-choices')
  @Header('Cache-Control', 'no-store')
  tripChoices(@Req() req: AdminRequest, @Query('date') date: string) {
    return this.orders.tripChoices(req, date);
  }

  @Get('orders/:id')
  @Header('Cache-Control', 'no-store')
  order(@Req() req: AdminRequest, @Param('id') id: string) { return this.orders.detail(req, id); }

  @Post('orders/:id/payment-exception')
  @Header('Cache-Control', 'no-store')
  paymentException(@Req() req: AdminRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.orders.paymentException(req, id, body);
  }

  @Get('refunds')
  @Header('Cache-Control', 'no-store')
  listRefunds(@Req() req: AdminRequest, @Query() query: unknown) { return this.orders.refunds(req, query); }

  @Get('refunds/orders/:id/requests/:key')
  @Header('Cache-Control', 'no-store')
  applicationResult(@Req() req: AdminRequest, @Param('id') id: string, @Param('key') key: string) {
    return this.refunds.result(req, id, key);
  }

  @Post('refunds/orders/:id/quote')
  @Header('Cache-Control', 'no-store')
  quote(@Req() req: AdminRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.refunds.apply(req, id, body, true);
  }

  @Post('refunds/orders/:id/apply')
  @Header('Cache-Control', 'no-store')
  apply(@Req() req: AdminRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.refunds.apply(req, id, body, false);
  }

  @Get('refunds/:id')
  @Header('Cache-Control', 'no-store')
  refund(@Req() req: AdminRequest, @Param('id') id: string) { return this.orders.refund(req, id); }

  @Post('refunds/:id/:action')
  @Header('Cache-Control', 'no-store')
  action(@Req() req: AdminRequest, @Param('id') id: string, @Param('action') action: string, @Body() body: unknown) {
    return this.refunds.action(req, id, action, body);
  }
}
