import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

@Injectable()
export class SimulatedCardTopUpProvider {
  async authorize(input: {
    cardToken: string;
    businessReference: string;
  }): Promise<
    | { approved: true; providerReference: string }
    | { approved: false; providerReference: string; declineCode: 'CARD_DECLINED' }
  > {
    // This local simulation never contacts a payment network or stores card data.
    const normalized = input.cardToken.trim().toLowerCase();
    if (normalized.includes('decline') || normalized === 'tok_card_declined') {
      return {
        approved: false,
        providerReference: `SIM-CARD-${randomUUID()}`,
        declineCode: 'CARD_DECLINED',
      };
    }
    return {
      approved: true,
      providerReference: `SIM-CARD-${randomUUID()}`,
    };
  }
}
