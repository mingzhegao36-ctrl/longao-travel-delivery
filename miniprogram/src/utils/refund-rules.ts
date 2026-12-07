export const refundSummary =
  '始发前7天及以上免费；24小时～7天内扣10%；24小时以内扣50%。'
  + '始发前不足15分钟不受理线上退票，车辆发车后不退票。';

export const rebookingInstructions = [
  '龙奥出行小程序购买的直通车票，不能直接线上改签。可选择：',
  '1. 原票按退票规则退票，重新购买新班次车票（最常用）。',
  '2. 提前拨打客服电话，在有余位前提下人工申请变更班次，按退票规则扣手续费，不是免费改期。',
];

export const refundRuleSections = [
  {
    title: '退票规则（旅客个人原因）',
    lines: [
      '以下时限统一按整班始发时间计算，不按乘客上车站时间计算。',
      '1. 发车前7天及以上取消：全额退款，不收手续费。',
      '2. 发车前24小时～7天内取消：扣10%退票费。',
      '3. 发车前24小时以内取消：扣50%退票费。',
      '4. 始发站发车前不足15分钟，不再受理线上退票；恰好15分钟仍可申请。',
      '5. 车辆已经发车，不退票。',
      '6. 不可抗力（大雪封路、道路管制）导致班车停运：全额退还车位费，不额外赔偿；只是晚点不停运，一般不退票。',
    ],
  },
  { title: '改票（改签）说明', lines: rebookingInstructions },
  {
    title: '办理渠道',
    lines: [
      '线上购票（龙奥出行小程序）：距始发至少15分钟时，直接在小程序提交退票。'
        + '临近发车时段线上关闭，需在发车前前往中央大街集散中心窗口现场办理。',
      '窗口购买的纸质票：只能到始发集散中心窗口办理退票。',
    ],
  },
];

type RulesMode = '' | 'full' | 'rebooking';
interface RulesHost { setData(data: { refundRulesMode: RulesMode }): void }

export function openRefundRules(host: RulesHost, mode: RulesMode = 'full') {
  host.setData({ refundRulesMode: mode });
}

export function closeRefundRules(host: RulesHost) {
  host.setData({ refundRulesMode: '' });
}

