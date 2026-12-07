import assert from 'node:assert/strict';
import test from 'node:test';
import { componentHarness } from './helpers/component-harness.mjs';

const component = new URL('../src/pages/admin/FeeReturnPanel.tsx', import.meta.url);
async function harness(detail) {
  const calls = [];
  const ui = await componentHarness(component, { props: { detail, disabled: false,
    open: id => calls.push(id), submit: (action, body) => calls.push([action, body]) } });
  return { ui, calls };
}
test('operator selects the actual ticket and must supply a reason to approve its service fee', async () => {
  const detail = { refund: { version: 3, state: 'SUCCEEDED' },
    feeReturn: { lines: [300, 150].map((feeFen, i) => ({ ticketId: 'ticket-' + i, nameMasked: '董*', feeFen })), children: [] } };
  const { ui, calls } = await harness(detail);
  ui.button('补退手续费').props.onClick();
  ui.all().filter(n => n.props.type === 'checkbox')[1].props.onChange({ target: { checked: true } });
  assert.equal(ui.button('核准补退 150').props.disabled, true);
  ui.all().find(n => n.type === 'input' && n.props.maxLength === 200).props.onChange({ target: { value: '协商补退' } });
  ui.button('核准补退 150').props.onClick();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['fee-return',
    { ticketIds: ['ticket-1'], amountFen: 150, version: 3, reason: '协商补退' }]]);
  detail.feeReturn = { lines: [], children: [{ id: 'child', state: 'APPROVED', amountFen: 150 }] };
  assert.equal(ui.button('补退手续费'), undefined);
  ui.button('查看补退单 · 150 · APPROVED').props.onClick();
  assert.equal(calls.at(-1), 'child');
});
test('registering a console receipt uses only the reconciliation operation and requires an exact reference', async () => {
  const { ui, calls } = await harness({ refund: { kind: 'ADMIN_FEE_RETURN', version: 1, amountFen: 450, state: 'APPROVED' },
    feeReturn: { lines: [], children: [] } });
  assert.equal(ui.button('核对并登记已退款').props.disabled, true);
  ui.all().find(n => n.type === 'input').props.onChange({ target: { value: 'external123' } });
  ui.button('核对并登记已退款').props.onClick();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['register-fee-receipt', { reference: 'external123', version: 1, amountFen: 450 }]]);
});
