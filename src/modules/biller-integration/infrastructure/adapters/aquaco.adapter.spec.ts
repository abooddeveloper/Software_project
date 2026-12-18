import { ConfigService } from '@nestjs/config';
import { AquaCoAdapter } from './aquaco.adapter.js';
import { BillerUnavailableError } from '../../domain/biller-adapter.js';
import { context, soap, xmlResponse } from './test-fetch.helpers.js';

describe('AquaCoAdapter (SOAP-style XML)', () => {
  const adapter = new AquaCoAdapter(new ConfigService({ AQUACO_URL: 'http://aqua.test' }));
  let fetchMock: jest.SpyInstance;

  const payment = (paymentReference: string, amount = '120.00') => ({
    billerCode: 'AQUACO',
    serviceCode: 'WATER_BILL',
    paymentReference,
    amount,
    fields: { accountNumber: '123456' },
  });

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => fetchMock.mockRestore());

  it('builds an XML inquiry with AcctNo and maps the answer to FOUND', async () => {
    fetchMock.mockResolvedValue(
      xmlResponse(
        200,
        soap('BillInquiryResponse', {
          ResultCode: '000',
          AcctNo: '123456',
          Amt: '120.00',
          BillNo: 'WB-123456-202612',
          CustName: 'Sara Mahmoud',
        }),
      ),
    );

    const result = await adapter.inquire(
      { billerCode: 'AQUACO', serviceCode: 'WATER_BILL', fields: { accountNumber: '123456' } },
      context(),
    );

    expect(result).toEqual({
      status: 'FOUND',
      amount: '120.00',
      billReference: 'WB-123456-202612',
      customerName: 'Sara Mahmoud',
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://aqua.test/soap');
    expect(init.body).toContain('<BillInquiryRequest><AcctNo>123456</AcctNo></BillInquiryRequest>');
  });

  it('maps inquiry error E101 (account closed) to NOT_FOUND with a clear reason', async () => {
    fetchMock.mockResolvedValue(
      xmlResponse(200, soap('BillInquiryResponse', { ResultCode: 'E101', ResultDesc: 'x' })),
    );
    const result = await adapter.inquire(
      { billerCode: 'AQUACO', serviceCode: 'WATER_BILL', fields: { accountNumber: '999999' } },
      context(),
    );
    expect(result).toEqual({ status: 'NOT_FOUND', reason: 'The water account is closed' });
  });

  it('sends AcctNo, Amt and TxnRef and maps 000 to CONFIRMED', async () => {
    fetchMock.mockResolvedValue(
      xmlResponse(
        200,
        soap('PaymentResponse', { ResultCode: '000', ConfNo: 'AQ1', TxnRef: 'PL-1' }),
      ),
    );
    const result = await adapter.pay(payment('PL-1'), context());
    expect(result).toEqual({ outcome: 'CONFIRMED', billerReference: 'AQ1' });
    const body = (fetchMock.mock.calls[0][1] as RequestInit).body as string;
    expect(body).toContain('<AcctNo>123456</AcctNo>');
    expect(body).toContain('<Amt>120.00</Amt>');
    expect(body).toContain('<TxnRef>PL-1</TxnRef>');
  });

  it.each([
    ['E100', 'ACCOUNT_NOT_FOUND', 'The water account number was not found'],
    ['E101', 'ACCOUNT_CLOSED', 'The water account is closed'],
    ['E205', 'AMOUNT_MISMATCH', 'The amount does not match the water bill'],
    ['E301', 'REFUSED_BY_BILLER', 'AquaCo refused the payment'],
    ['E777', 'REFUSED_BY_BILLER', 'AquaCo refused the payment (code E777)'],
  ])('maps AquaCo error %s to REFUSED %s', async (code, refusalCode, refusalReason) => {
    fetchMock.mockResolvedValue(
      xmlResponse(200, soap('PaymentResponse', { ResultCode: code, TxnRef: 'PL-2' })),
    );
    await expect(adapter.pay(payment('PL-2'), context())).resolves.toEqual({
      outcome: 'REFUSED',
      refusalCode,
      refusalReason,
    });
  });

  it('treats a 503 or an unreadable answer as unavailable', async () => {
    fetchMock.mockResolvedValueOnce(xmlResponse(503, '<Fault/>'));
    await expect(adapter.pay(payment('PL-3'), context())).rejects.toBeInstanceOf(
      BillerUnavailableError,
    );
    fetchMock.mockResolvedValueOnce(xmlResponse(200, '<html>gateway</html>'));
    await expect(adapter.pay(payment('PL-3'), context())).rejects.toBeInstanceOf(
      BillerUnavailableError,
    );
  });

  it('maps status queries: 000 -> CONFIRMED, E404 -> NOT_FOUND, E205 -> REFUSED', async () => {
    fetchMock.mockResolvedValueOnce(
      xmlResponse(200, soap('TxnStatusResponse', { ResultCode: '000', ConfNo: 'AQ9' })),
    );
    await expect(adapter.queryStatus('PL-9', context())).resolves.toEqual({
      outcome: 'CONFIRMED',
      billerReference: 'AQ9',
    });
    expect((fetchMock.mock.calls[0][1] as RequestInit).body).toContain('<TxnRef>PL-9</TxnRef>');

    fetchMock.mockResolvedValueOnce(
      xmlResponse(200, soap('TxnStatusResponse', { ResultCode: 'E404' })),
    );
    await expect(adapter.queryStatus('PL-10', context())).resolves.toEqual({
      outcome: 'NOT_FOUND',
    });

    fetchMock.mockResolvedValueOnce(
      xmlResponse(200, soap('TxnStatusResponse', { ResultCode: 'E205' })),
    );
    await expect(adapter.queryStatus('PL-11', context())).resolves.toMatchObject({
      outcome: 'REFUSED',
      refusalCode: 'AMOUNT_MISMATCH',
    });
  });

  it('escapes XML special characters in field values', async () => {
    fetchMock.mockResolvedValue(
      xmlResponse(200, soap('BillInquiryResponse', { ResultCode: 'E100' })),
    );
    await adapter.inquire(
      { billerCode: 'AQUACO', serviceCode: 'WATER_BILL', fields: { accountNumber: '1<2&3' } },
      context(),
    );
    expect((fetchMock.mock.calls[0][1] as RequestInit).body).toContain(
      '<AcctNo>1&lt;2&amp;3</AcctNo>',
    );
  });
});
