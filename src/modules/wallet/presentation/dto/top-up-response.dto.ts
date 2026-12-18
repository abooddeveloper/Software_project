import { ApiProperty } from '@nestjs/swagger';
import { WalletTopUpMethod } from '@prisma/client';
import { MoneyDto } from './wallet-response.types.js';

export class TopUpResponseDto {
  @ApiProperty({ format: 'uuid' })
  topUpId!: string;
  @ApiProperty({ format: 'uuid' })
  walletId!: string;
  @ApiProperty({ format: 'uuid' })
  userId!: string;
  @ApiProperty({ enum: WalletTopUpMethod })
  method!: WalletTopUpMethod;
  @ApiProperty()
  businessReference!: string;
  @ApiProperty({ format: 'uuid' })
  ledgerTransactionId!: string;
  @ApiProperty({ type: () => MoneyDto })
  amount!: MoneyDto;
  @ApiProperty({ enum: ['POSTED', 'ALREADY_POSTED'] })
  status!: 'POSTED' | 'ALREADY_POSTED';
  @ApiProperty({ type: () => MoneyDto })
  available!: MoneyDto;
  @ApiProperty({ type: () => MoneyDto })
  held!: MoneyDto;
  @ApiProperty({ type: () => MoneyDto })
  total!: MoneyDto;
  @ApiProperty({ example: 'EGP', enum: ['EGP'] })
  currency!: 'EGP';
  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}
