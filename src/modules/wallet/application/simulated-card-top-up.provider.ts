import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

@Injectable()
export class SimulatedCardTopUpProvider {
  async authorize(input: {
    cardToken: string;
    businessReference: string;
  }): Promise<{ approved: true; providerReference: string }> {
    // This local simulation never contacts a payment network or stores card data.
    void input.cardToken;
    return {
      approved: true,
      providerReference: `SIM-CARD-${randomUUID()}`,
    };
  }
}
