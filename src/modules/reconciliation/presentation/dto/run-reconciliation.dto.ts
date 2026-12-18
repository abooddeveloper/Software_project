import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class RunReconciliationDto {
  @ApiProperty({ example: 'ELECTROCO' })
  @IsString()
  @Matches(/^[A-Z0-9_]{2,40}$/)
  billerCode!: string;

  @ApiProperty({ example: '2026-12-17', description: 'Africa/Cairo business day (YYYY-MM-DD)' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  day!: string;

  @ApiProperty({
    description: 'CSV with header paymentReference,amount,status (status PAID or NOT_FOUND)',
    example: 'paymentReference,amount,status\nPAY-1,100.00,PAID',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(5_000_000)
  settlementCsv!: string;
}
