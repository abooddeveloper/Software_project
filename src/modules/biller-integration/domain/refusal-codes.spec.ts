import { mapAquaCoResultCode, mapElectroCoError, mapTopUpNetError } from './refusal-codes.js';

describe('biller refusal code mapping', () => {
  it('maps AquaCo codes to our refusal codes and reasons', () => {
    expect(mapAquaCoResultCode('E101')).toEqual({
      refusalCode: 'ACCOUNT_CLOSED',
      refusalReason: 'The water account is closed',
    });
    expect(mapAquaCoResultCode('E205').refusalCode).toBe('AMOUNT_MISMATCH');
    expect(mapAquaCoResultCode('E900').refusalCode).toBe('INVALID_REQUEST');
    expect(mapAquaCoResultCode('X1')).toEqual({
      refusalCode: 'REFUSED_BY_BILLER',
      refusalReason: 'AquaCo refused the payment (code X1)',
    });
  });

  it('maps ElectroCo and TopUpNet error codes, with a generic fallback', () => {
    expect(mapElectroCoError('METER_NOT_FOUND').refusalCode).toBe('ACCOUNT_NOT_FOUND');
    expect(mapElectroCoError(undefined).refusalCode).toBe('REFUSED_BY_BILLER');
    expect(mapTopUpNetError('TN_REFUSED').refusalCode).toBe('REFUSED_BY_BILLER');
    expect(mapTopUpNetError('TN_INVALID_MSISDN').refusalCode).toBe('INVALID_MOBILE_NUMBER');
    expect(mapTopUpNetError('TN_OTHER', 'Operator busy')).toEqual({
      refusalCode: 'REFUSED_BY_BILLER',
      refusalReason: 'TopUpNet refused the top-up: Operator busy',
    });
  });
});
