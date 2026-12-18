import { ApiProperty } from '@nestjs/swagger';
import { IsISO8601, IsObject, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

export class UpdateFeeRuleDto {
  @ApiProperty({
    description: 'FIXED {amount}, PERCENTAGE {percent, minimum} or TIERED {tiers:[{upTo, fee}]}',
    example: { kind: 'FIXED', amount: '3.00' },
  })
  @IsObject()
  rule!: Record<string, unknown>;
}

export class CreatePromotionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  billerId!: string;

  @ApiProperty({ example: '2026-12-01T00:00:00+02:00' })
  @IsISO8601()
  startsAt!: string;

  @ApiProperty({ example: '2026-12-08T00:00:00+02:00' })
  @IsISO8601()
  endsAt!: string;
}

export class UpdateSettingDto {
  @ApiProperty({ example: '30000.00' })
  @IsString()
  @MaxLength(120)
  value!: string;
}

export class FeeQuoteQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  serviceId!: string;

  @ApiProperty({ example: '350.00' })
  @IsString()
  @Matches(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/)
  amount!: string;
}
