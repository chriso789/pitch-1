import { describe, it, expect } from 'vitest';
import { approvedStripeMethods, checkoutHasSettled, safeQuickBooksPayUrl } from '../../../../supabase/functions/_shared/payments/payment-policy';

const active = { charges_enabled: true, capabilities: { card_payments: 'active', us_bank_account_ach_payments: 'active' } };
describe('contractor-approved bank payments', () => {
  it('offers both Stripe methods only when enabled and approved', () => {
    expect(approvedStripeMethods({ quickbooks: true, stripe: true, stripeBank: true }, active)).toEqual(['card', 'us_bank_account']);
  });
  it('does not offer bank payments without contractor opt-in', () => {
    expect(approvedStripeMethods({ quickbooks: true, stripe: true, stripeBank: false }, active)).toEqual(['card']);
  });
  it('allows bank-only payments when card payments are switched off', () => {
    expect(approvedStripeMethods({ quickbooks: false, stripe: false, stripeBank: true }, active)).toEqual(['us_bank_account']);
  });
  it('refuses bank payments until Stripe capability is active', () => {
    expect(approvedStripeMethods({ quickbooks: true, stripe: false, stripeBank: true }, { ...active, capabilities: { us_bank_account_ach_payments: 'pending' } })).toEqual([]);
  });
  it('never accepts payments into an unavailable account', () => {
    expect(approvedStripeMethods({ quickbooks: true, stripe: true, stripeBank: true }, { ...active, charges_enabled: false })).toEqual([]);
    expect(approvedStripeMethods({ quickbooks: true, stripe: true, stripeBank: true }, null)).toEqual([]);
  });
  it('does not mark pending ACH checkout as paid', () => {
    expect(checkoutHasSettled({ payment_status: 'unpaid' })).toBe(false);
    expect(checkoutHasSettled({ payment_status: 'paid' })).toBe(true);
  });
  it('accepts only secure QuickBooks-hosted destinations', () => {
    expect(safeQuickBooksPayUrl('https://connect.intuit.com/portal/invoice/123')).toBe('https://connect.intuit.com/portal/invoice/123');
    expect(safeQuickBooksPayUrl('https://intuit.com.attacker.example/pay')).toBeNull();
    expect(safeQuickBooksPayUrl('http://connect.intuit.com/pay')).toBeNull();
  });
});