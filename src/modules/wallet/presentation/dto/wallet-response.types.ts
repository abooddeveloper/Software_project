import { ApiProperty } from '@nestjs/swagger';

export class MoneyDto {
  @ApiProperty({ example: '125.50', type: String })
  amount!: string;

  @ApiProperty({ example: 'EGP', enum: ['EGP'] })
  currency!: 'EGP';
}
