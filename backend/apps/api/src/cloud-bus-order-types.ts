import type { CloudCatalogService } from './cloud-catalog.service.js';
import type { Traveller } from './travellers.service.js';
import type { pricePassengers } from './bus-pricing.js';
type Selection = Awaited<ReturnType<CloudCatalogService['orderSelection']>>;
export interface CloudOrder {
  id: string;
  orderNo: string;
  ownerId: string;
  createdAt: string;
  businessType: 'BUS';
  status: 'SUBMITTED' | 'CANCELLED' | 'EXPIRED' | 'PAID' | 'REVIEW';
  paymentStatus: 'NOT_OPEN' | 'PENDING' | 'CLOSED' | 'PAID' | 'REFUNDED';
  paymentMode: 'NOT_CONNECTED' | 'WECHAT_PAY';
  fulfillmentStatus: 'UNCONFIRMED';
  inventoryStatus: 'HELD' | 'SOLD' | 'RELEASED';
  closeReason?: 'CANCEL' | 'EXPIRE';
  closeEvidence?: 'NEVER_OPENED' | 'WECHAT_CLOSED' | 'WECHAT_MISSING_RECONCILED';
  paymentReview?: 'ORDER_NOT_EXIST' | 'LATE_PAYMENT' | 'PAID_AFTER_CLOSE';
  suspension?: {
    confirmedAt: string;
    eligibleTickets: string[];
  };
  refundedSeats?: number;
  refundedFen?: number;
  aftersalesHold?: boolean;
  rebooking?: { sourceOrderId: string; refundId: string };
  selection: Selection;
  passengers: Traveller[];
  manualPassengerIds?: string[];
  contact: {
    name: string;
    phone: string;
  };
  pricing: ReturnType<typeof pricePassengers>;
  amountDueFen: number;
  dataMode: 'mysql-orders';
  reservation: {
    seats: number;
    segments: {
      fromId: string;
      toId: string;
    }[];
    paymentDeadline: string;
  };
}
