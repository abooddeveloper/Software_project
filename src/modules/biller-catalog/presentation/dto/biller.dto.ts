import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BillerCategory, BillerIntegrationType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

const MONEY = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;

export class InputFieldDto {
  @ApiProperty({ example: 'meterNumber' })
  @IsString()
  @Matches(/^[a-zA-Z][a-zA-Z0-9]{0,39}$/)
  name!: string;

  @ApiProperty({ example: 'Meter number' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  label!: string;

  @ApiProperty({ enum: ['string'] })
  @IsIn(['string'])
  type!: 'string';

  @ApiPropertyOptional({ example: '^[0-9]{5,12}$' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  pattern?: string;
}

export class CreateBillerDto {
  @ApiProperty({ example: 'NETCO' })
  @IsString()
  @Matches(/^[A-Za-z][A-Za-z0-9_]{1,39}$/)
  code!: string;

  @ApiProperty({ example: 'NetCo' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ enum: BillerCategory })
  @IsEnum(BillerCategory)
  category!: BillerCategory;

  @ApiProperty({ enum: BillerIntegrationType })
  @IsEnum(BillerIntegrationType)
  integrationType!: BillerIntegrationType;
}

export class UpdateBillerDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ enum: BillerCategory })
  @IsOptional()
  @IsEnum(BillerCategory)
  category?: BillerCategory;

  @ApiPropertyOptional({ enum: BillerIntegrationType })
  @IsOptional()
  @IsEnum(BillerIntegrationType)
  integrationType?: BillerIntegrationType;

  @ApiPropertyOptional({ description: 'false disables the biller (US-08 AC2)' })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateServiceDto {
  @ApiProperty({ example: 'ELECTRICITY_BILL' })
  @IsString()
  @Matches(/^[A-Za-z][A-Za-z0-9_]{1,59}$/)
  code!: string;

  @ApiProperty({ example: 'Electricity bill' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiProperty()
  @IsBoolean()
  inquiryRequired!: boolean;

  @ApiProperty({ example: '5.00' })
  @IsString()
  @Matches(MONEY)
  minAmount!: string;

  @ApiProperty({ example: '10000.00' })
  @IsString()
  @Matches(MONEY)
  maxAmount!: string;

  @ApiProperty({ type: [InputFieldDto] })
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => InputFieldDto)
  inputFields!: InputFieldDto[];
}

export class UpdateServiceDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  inquiryRequired?: boolean;

  @ApiPropertyOptional({ example: '5.00' })
  @IsOptional()
  @IsString()
  @Matches(MONEY)
  minAmount?: string;

  @ApiPropertyOptional({ example: '10000.00' })
  @IsOptional()
  @IsString()
  @Matches(MONEY)
  maxAmount?: string;

  @ApiPropertyOptional({ type: [InputFieldDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => InputFieldDto)
  inputFields?: InputFieldDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
