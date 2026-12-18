import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const MONEY = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;

export class InquiryDto {
  @ApiProperty({ format: 'uuid', example: '5d0c6f0e-0002-4000-8000-000000000001' })
  @IsUUID()
  serviceId!: string;

  @ApiProperty({ example: { meterNumber: '12345' } })
  @IsObject()
  fields!: Record<string, string>;

  @ApiPropertyOptional({
    example: '50.00',
    description: 'Only for services without inquiry (mobile top-up)',
  })
  @IsOptional()
  @IsString()
  @Matches(MONEY)
  amount?: string;
}

export class PayDto {
  @ApiProperty({ format: 'uuid', example: '5d0c6f0e-0002-4000-8000-000000000001' })
  @IsUUID()
  serviceId!: string;

  @ApiProperty({ example: { meterNumber: '12345' } })
  @IsObject()
  fields!: Record<string, string>;

  @ApiProperty({ example: '350.00' })
  @IsString()
  @Matches(MONEY)
  amount!: string;

  @ApiProperty({
    example: 'b3f1c2d4-pay-1',
    description: 'Required; repeating it returns the original payment',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  idempotencyKey!: string;

  @ApiPropertyOptional({
    example: '01012345678',
    description: 'Walk-in customer phone for the SMS receipt (agents)',
  })
  @IsOptional()
  @Matches(/^01[0125]\d{8}$/)
  customerPhone?: string;
}

export class ListPaymentsQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class SupportSearchQueryDto extends ListPaymentsQueryDto {
  @ApiPropertyOptional({
    enum: [
      'INITIATED',
      'FUNDS_HELD',
      'SENT_TO_BILLER',
      'COMPLETED',
      'FAILED',
      'UNKNOWN',
      'REJECTED',
      'REFUNDED',
    ],
  })
  @IsOptional()
  @IsIn([
    'INITIATED',
    'FUNDS_HELD',
    'SENT_TO_BILLER',
    'COMPLETED',
    'FAILED',
    'UNKNOWN',
    'REJECTED',
    'REFUNDED',
  ])
  status?:
    | 'INITIATED'
    | 'FUNDS_HELD'
    | 'SENT_TO_BILLER'
    | 'COMPLETED'
    | 'FAILED'
    | 'UNKNOWN'
    | 'REJECTED'
    | 'REFUNDED';

  @ApiPropertyOptional({ example: 'ELECTROCO' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  billerCode?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  payerUserId?: string;
}

export class RefundDto {
  @ApiProperty({ example: 'Customer charged for a bill the biller reversed' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class DailyTotalsQueryDto {
  @ApiPropertyOptional({ example: '2026-12-18' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  day?: string;
}
