import { fromPaisa, toPaisa, toMoneyString } from '@qrdining/shared';

/**
 * Money arithmetic. The API transmits decimal strings and does all arithmetic in
 * integer paisa; these tests exist so a future refactor cannot quietly reintroduce
 * `Number(price) * quantity` (D-31).
 */
describe('money: integer paisa arithmetic', () => {
  it('MONEY-01 adds the change-sized amounts that break IEEE-754 floats', () => {
    // 0.1 + 0.2 === 0.30000000000000004 in floats; in paisa it is 10 + 20 = 30.
    expect(fromPaisa(toPaisa('0.10') + toPaisa('0.20'))).toBe('0.30');
    // 3 × ৳0.10 + ৳0.20 = ৳0.50 exactly.
    expect(fromPaisa(toPaisa('0.10') * 3 + toPaisa('0.20'))).toBe('0.50');
  });

  it('MONEY-02 survives a thousand additions without drifting', () => {
    let total = 0;
    for (let index = 0; index < 1000; index += 1) total += toPaisa('0.10');
    expect(fromPaisa(total)).toBe('100.00');

    // The same loop in floats does not land on 100.00.
    let floatTotal = 0;
    for (let index = 0; index < 1000; index += 1) floatTotal += 0.1;
    expect(floatTotal).not.toBe(100);
    expect(floatTotal.toFixed(2)).toBe('100.00'); // what a naive impl would print, by luck
  });

  it('MONEY-03 normalises and rejects malformed amounts loudly', () => {
    expect(toMoneyString('7.5')).toBe('7.50');
    expect(toMoneyString(0)).toBe('0.00');
    expect(toMoneyString('1234')).toBe('1234.00');
    expect(() => toMoneyString('-1.00')).toThrow();
    expect(() => toMoneyString('1.234')).toThrow();
    expect(() => fromPaisa(-1)).toThrow();
    expect(() => fromPaisa(1.5)).toThrow();
  });

  it('MONEY-04 computes VAT, service charge and a percentage discount in paisa', () => {
    const subtotal = 123_456; // ৳1,234.56
    const vat = Math.round((subtotal * 500) / 10_000); // 5%
    const service = Math.round((subtotal * 1000) / 10_000); // 10%
    const discount = Math.round((subtotal * 700) / 10_000); // 7%
    expect(fromPaisa(vat)).toBe('61.73');
    expect(fromPaisa(service)).toBe('123.46');
    expect(fromPaisa(discount)).toBe('86.42');
    expect(fromPaisa(subtotal + vat + service - discount)).toBe('1333.33');
  });
});
