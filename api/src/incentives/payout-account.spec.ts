import { OPERATOR_LABELS, PAYOUT_OPERATORS, formatPhone, guessOperator, isOperator, maskPhone, normalizePhone } from './payout-account';

describe('payout account rules', () => {
  it('normalises a DRC mobile number to E.164 and refuses everything else', () => {
    expect(normalizePhone('+243 81 234 5678')).toBe('+243812345678');
    expect(normalizePhone('0997654321')).toBe('+243997654321');
    expect(normalizePhone(' 00243 85.123.4567 ')).toBe('+243851234567');
    for (const bad of [null, undefined, 12345, '', '   ', '+243 12 345 6789', '+243 81 234 567', '+243 81 234 56789', '+250 78 123 4567', 'call me', '+243-81-234-5678x']) expect(normalizePhone(bad)).toBeNull();
  });

  it('formats and masks: the mask keeps the network digits and the last two', () => {
    expect(formatPhone('+243812345678')).toBe('+243 81 234 5678');
    expect(maskPhone('+243812345678')).toBe('+243 81 ••• ••78');
    expect(maskPhone(null)).toBe('');
    expect(maskPhone('garbage')).toBe('');
    expect(maskPhone('+243812345678')).not.toMatch(/234|5678/);
  });

  it('guesses the network from the prefix, only as a hint', () => {
    expect(guessOperator('+243812345678')).toBe('VODACOM_MPESA_COD');
    expect(guessOperator('+243852345678')).toBe('ORANGE_COD');
    expect(guessOperator('+243972345678')).toBe('AIRTEL_COD');
    expect(guessOperator('+243902345678')).toBe('AFRICELL_COD');
    expect(guessOperator('+243862345678')).toBeNull();
    expect(guessOperator(null)).toBeNull();
  });

  it('every network has a label', () => {
    for (const op of PAYOUT_OPERATORS) {
      expect(isOperator(op)).toBe(true);
      expect(OPERATOR_LABELS[op]).toBeTruthy();
    }
    expect(isOperator('MTN_RWA')).toBe(false);
  });
});
