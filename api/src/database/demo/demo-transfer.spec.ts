import { DEMO_PRODUCTS } from './demo-catalog';
import { orderSpecs } from './demo-commerce';
import type { OrderSpec } from './demo-commerce';
import { customerSpecs } from './demo-customers';
import { afterSaleSpecs } from './demo-aftersale';
import { orderTypeSpecs } from './demo-orders';
import { roundSpecs } from './demo-rider-round';
import { transferSpecs } from './demo-transfer';

/** The seed finds an order again by its customer and lines, so two baskets of one customer must never be the same. */
const basket = (s: OrderSpec) =>
  s.lines
    .map((l) => `${l.sku}|${l.variant ?? 'Default'}|${l.qty ?? 1}`)
    .sort()
    .join(';');

describe('demo transfer-run orders (M1 to M4)', () => {
  const specs = transferSpecs();
  const others = [...orderSpecs(), ...orderTypeSpecs(), ...afterSaleSpecs(), ...customerSpecs(), ...roundSpecs()];

  it('makes the four orders M1 to M4, each wallet-paid, on a pinned Maluku address, held at the warehouse', () => {
    expect(specs.map((s) => s.key)).toEqual(['M1', 'M2', 'M3', 'M4']);
    for (const s of specs) {
      expect(s.pay).toBeUndefined();
      expect(s.express).toBeFalsy();
      expect(['maluku', 'kasongoMaluku']).toContain(s.address);
      expect(s.stage).toBe('at_hub');
    }
  });

  it('uses live listings of stores A, B and C with room in stock', () => {
    for (const s of specs)
      for (const l of s.lines) {
        const p = DEMO_PRODUCTS.find((x) => x.sku === l.sku);
        expect(p).toBeDefined();
        expect(p!.state).toBe('live');
        expect(['A', 'B', 'C']).toContain(p!.store);
        expect(p!.stock).toBeGreaterThanOrEqual((l.qty ?? 1) + 5);
      }
  });

  it('never takes more of a listing than the catalogue holds, counting every order of the demo', () => {
    const skus = new Set(specs.flatMap((s) => s.lines.map((l) => l.sku)));
    for (const sku of skus) {
      const demand = [...others, ...specs].reduce((n, s) => n + s.lines.filter((l) => l.sku === sku).reduce((m, l) => m + (l.qty ?? 1), 0), 0);
      expect(demand).toBeLessThanOrEqual(DEMO_PRODUCTS.find((x) => x.sku === sku)!.stock);
    }
  });

  it('has a basket no other order of the same customer shares, and unique keys', () => {
    expect(others.map((o) => o.key).filter((k) => specs.some((s) => s.key === k))).toEqual([]);
    for (const s of specs) {
      const same = [...others, ...specs.filter((x) => x !== s)].filter((o) => o.customer === s.customer && basket(o) === basket(s));
      expect(same.map((o) => o.key)).toEqual([]);
    }
  });

  it('dates M1 as delivered before the return and M2 to M4 as still on their way', () => {
    const [m1, m2, m3, m4] = specs;
    expect(m1.deliveredAgoH).toBeLessThan(m1.placedAgoH);
    expect(m1.caseAgoH).toBeLessThan(m1.deliveredAgoH!);
    for (const s of [m2, m3, m4]) {
      expect(s.deliveredAgoH).toBeUndefined();
      expect(s.caseAgoH).toBeUndefined();
    }
    expect(m1.placedAgoH).toBeGreaterThan(m2.placedAgoH);
    expect(m2.placedAgoH).toBeGreaterThan(m3.placedAgoH);
    expect(m3.placedAgoH).toBeGreaterThan(m4.placedAgoH);
  });
});
