import { ApiProperty } from '@nestjs/swagger';
import type { WalletTransactionType } from '../../../../shared/interfaces/wallet-public-service.interface.js';
import { MoneyDto } from './wallet-response.types.js';

export class WalletTransactionResponseDto {
  @ApiProperty({ format: 'uuid' })
  transactionId!: string;

  @ApiProperty({
    enum: [
      'TOP_UP_CARD',
      'TOP_UP_AGENT_CASH',
      'HOLD',
      'CAPTURE',
      'HOLD_RELEASE',
      'COMPLETED_PAYMENT_REFUND',
      'AGENT_COMMISSION',
      'ADJUSTMENT',
    ],
  })
  type!: WalletTransactionType;

  @ApiProperty()
  businessReference!: string;

  @ApiProperty({ type: () => MoneyDto })
  amount!: MoneyDto;

  @ApiProperty({ type: () => MoneyDto })
  availableAfter!: MoneyDto;

  @ApiProperty({ type: () => MoneyDto })
  heldAfter!: MoneyDto;

  @ApiProperty({ format: 'date-time' })
  occurredAt!: string;

  @ApiProperty()
  description!: string;
}
