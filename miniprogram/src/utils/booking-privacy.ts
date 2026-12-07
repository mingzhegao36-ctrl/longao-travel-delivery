import { onSessionChange } from './session';
import { cancelQuoteTimer } from './booking-quote';

type BookingPage = Parameters<typeof cancelQuoteTimer>[0] & {
  _epoch: number;
  _owner: string;
  _requestKey: string;
  _contactEdited: boolean;
};
const listeners = new WeakMap<BookingPage, () => void>();

export function watchBookingSession(page: BookingPage) {
  listeners.get(page)?.();
  listeners.set(page, onSessionChange(() => clearBookingSession(page)));
}

export function clearBookingSession(page: BookingPage, dispose = false) {
  if (dispose) {
    listeners.get(page)?.();
    listeners.delete(page);
  }
  cancelQuoteTimer(page);
  page._epoch++;
  page._quoteEpoch++;
  page._owner = '';
  page._requestKey = '';
  page._contactEdited = false;
  // Keep persisted owner-scoped idempotency records for unknown-result recovery.
  page.setData({
    profile: null, selection: null, passengers: [], selectedCount: 0, hasSelf: false,
    contactName: '', contactPhone: '', quote: null, ticketRows: [], total: '', discount: '',
    loading: false, busy: false, quoteLoading: false, couponLoading: false,
    acknowledged: false, successId: '', pendingUrl: '', error: '', submitError: '', quoteError: '',
    couponIndex: 0, couponClaimId: '', coupons: [{ id: '', label: '不使用优惠券' }], couponNotice: '',
  });
}
