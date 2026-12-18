import { ApiProperty } from '@nestjs/swagger';
import { MoneyDto } from './wallet-response.types.js';

export class WalletBalanceResponseDto {
  @ApiProperty({ format: 'uuid' })
  walletId!: string;

  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ type: () => MoneyDto })
  available!: MoneyDto;

  @ApiProperty({ type: () => MoneyDto })
  held!: MoneyDto;

  @ApiProperty({ type: () => MoneyDto })
  total!: MoneyDto;

  @ApiProperty({ example: 'EGP', enum: ['EGP'] })
  currency!: 'EGP';

  @ApiProperty({ format: 'date-time' })
  asOf!: string;
}
