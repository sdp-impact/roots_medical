import {
  ACTIVE_DELIVERY_STATUSES,
  deliveryStatusLabel,
  deliveryStatusTone,
  deliveryUrgencyLabel,
  deliveryUrgencyTone,
} from './deliveryDisplay';
import { DeliveryStatus, DeliveryUrgency } from '@/types/db';

// This rule is documented in docs/BUSINESS_RULES.md as duplicated,
// independently, in three places (this file, courier_sign_out_precheck(),
// and courier_get_assigned_deliveries()/courier_update_delivery_status() in
// supabase/schema.sql) with "no compiler-enforced sync" — exactly the kind
// of drift an automated test is meant to catch. This test cannot verify the
// SQL side, but it pins down what this file itself claims the rule is, so a
// future change here is a deliberate, visible diff, not a silent one.
describe('ACTIVE_DELIVERY_STATUSES', () => {
  it('excludes exactly the two terminal statuses (delivered, cancelled)', () => {
    const allStatuses: DeliveryStatus[] = [
      'requested',
      'assigned',
      'en_route_to_pickup',
      'picked_up',
      'en_route_to_dropoff',
      'delivered',
      'exception',
      'cancelled',
    ];
    const terminal: DeliveryStatus[] = ['delivered', 'cancelled'];
    const expectedActive = allStatuses.filter((status) => !terminal.includes(status));

    expect([...ACTIVE_DELIVERY_STATUSES].sort()).toEqual([...expectedActive].sort());
  });

  it('does not include delivered or cancelled', () => {
    expect(ACTIVE_DELIVERY_STATUSES).not.toContain('delivered');
    expect(ACTIVE_DELIVERY_STATUSES).not.toContain('cancelled');
  });
});

// Completeness checks: a Record<DeliveryStatus, ...>/<DeliveryUrgency, ...>
// missing a key would be a TypeScript compile error today (the type
// enforces every enum member has an entry) — these tests exist mainly to
// document that guarantee explicitly and to keep failing loudly if the
// underlying type is ever loosened (e.g. to a Partial<Record<...>>) without
// someone noticing the safety net weakened.
describe('status/urgency label and tone tables', () => {
  const allStatuses: DeliveryStatus[] = [
    'requested',
    'assigned',
    'en_route_to_pickup',
    'picked_up',
    'en_route_to_dropoff',
    'delivered',
    'exception',
    'cancelled',
  ];
  const allUrgencies: DeliveryUrgency[] = ['standard', 'priority', 'stat'];

  it('has a label and tone for every delivery status', () => {
    for (const status of allStatuses) {
      expect(deliveryStatusLabel[status]).toEqual(expect.any(String));
      expect(deliveryStatusTone[status]).toEqual(expect.any(String));
    }
  });

  it('has a label and tone for every delivery urgency', () => {
    for (const urgency of allUrgencies) {
      expect(deliveryUrgencyLabel[urgency]).toEqual(expect.any(String));
      expect(deliveryUrgencyTone[urgency]).toEqual(expect.any(String));
    }
  });
});
