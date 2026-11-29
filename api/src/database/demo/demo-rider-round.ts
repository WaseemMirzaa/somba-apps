import type { OrderSpec } from './demo-commerce';

/**
 * The round of `rider.two` (R6 milestone demo): three paid orders whose packages are already at the warehouse, each going to a
 * commune near Kasa-Vubu. `demo-rider-milestone.ts` gives their delivery legs to `rider.two` (the way the desk does) and puts the
 * rider on the road with two of them, so a rider is mid-round: deliveries open, a bag to fill, and ready pickups of stores C and G
 * within a short ride of the last stop (store A a little farther, store B well outside the 3 km radius).
 *
 * Plain order specs: the order machinery (`seedCommerce`) makes them once, backdates them, and finds them again by their lines.
 * The LAST one is the stop the rider finishes the round near (Kasa-Vubu: the pin the return-trip rules measure from).
 */
export const ROUND_KEYS = ['R1', 'R2', 'R3'] as const;

export function roundSpecs(): OrderSpec[] {
  return [
    {
      key: 'R1',
      customer: 'reviewer.2',
      lines: [{ sku: 'MK-OIL' }, { sku: 'MC-FAN' }],
      address: 'kalamu',
      stage: 'at_hub',
      placedAgoH: 7,
    },
    {
      key: 'R2',
      customer: 'reviewer.3',
      lines: [{ sku: 'MB-FLR' }, { sku: 'MK-LMP' }],
      address: 'bandalungwa',
      stage: 'at_hub',
      placedAgoH: 6,
    },
    {
      key: 'R3',
      customer: 'reviewer.1',
      lines: [{ sku: 'MC-CHG' }, { sku: 'MK-HNY' }],
      address: 'kasavubu',
      stage: 'at_hub',
      placedAgoH: 5,
    },
  ];
}
