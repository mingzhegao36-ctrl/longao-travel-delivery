import type { Pricing } from './bus-orders';

interface QuotePage {
  _quoteTimer: ReturnType<typeof setTimeout> | null;
  _quoteEpoch: number;
  data: { selectedCount: number };
  setData(patch: Record<string, unknown>): void;
  refreshQuote(): Promise<void>;
}

export function cancelQuoteTimer(page: QuotePage) {
  if (page._quoteTimer !== null) clearTimeout(page._quoteTimer);
  page._quoteTimer = null;
}

export function scheduleQuote(page: QuotePage, token: () => string) {
  cancelQuoteTimer(page);
  const epoch = ++page._quoteEpoch;
  const session = token();
  page.setData({
    quote: null, ticketRows: [], quoteError: '', total: '',
    acknowledged: false, quoteLoading: page.data.selectedCount > 0,
  });
  if (!page.data.selectedCount) return;
  page._quoteTimer = setTimeout(() => {
    page._quoteTimer = null;
    if (epoch !== page._quoteEpoch || session !== token()) return;
    void page.refreshQuote();
  }, 200);
}

export function quoteDisplay(quote: Pricing, price: (fen: number) => string) {
  return {
    quote, discount: price(quote.discountFen || 0), total: price(quote.totalFen),
    ticketRows: quote.tickets.map(ticket => ({
      name: ticket.name,
      manualIdentityRequired: quote.manualPassengerIds?.includes(ticket.passengerId),
      label: ticket.ticketType === 'CHILD_HALF' ? '儿童半价' : ticket.eligibleCompanion ? '成人票（可陪同）' : '成人票（未满18岁）',
      amount: price(ticket.unitFareFen),
      companion: quote.tickets.find(adult => adult.passengerId === ticket.companionId)?.name || '',
    })),
  };
}
