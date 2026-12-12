export const refundSummary = '原上车站预计发车前可全额退票，发车时及之后不可退。';

export const rebookingInstructions = [
  '如需更换班次，请在上车站发车前办理退票，再购买新班次车票。',
  '需要协助时请提前联系客服，重新购票以实际余位为准。',
];

export const refundRuleSections = [
  {
    title: '退票规则',
    lines: [
      refundSummary,
      '中途上车以购票时所选上车站的发车时间为准。',
      '请填写退票原因。符合条件的车票自动按实付可退余额原路退款，不收手续费。',
      '可按乘车人退票。退掉最后一名陪同成人时，须同时退掉全部儿童票。',
      '已核销的车票不能直接退票。如有误核销，请在发车前联系客服。',
      '班次停运时统一办理全额退票。',
    ],
  },
  { title: '改票（改签）说明', lines: rebookingInstructions },
  { title: '办理渠道', lines: ['小程序购票可在订单中退票。纸质票请到购票窗口办理。'] },
];

type RulesMode = '' | 'full' | 'rebooking';
interface RulesHost { setData(data: { refundRulesMode: RulesMode }): void }

export function openRefundRules(host: RulesHost, mode: RulesMode = 'full') {
  host.setData({ refundRulesMode: mode });
}

export function closeRefundRules(host: RulesHost) {
  host.setData({ refundRulesMode: '' });
}

