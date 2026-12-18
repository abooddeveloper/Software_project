import { ApiProperty } from '@nestjs/swagger';
import { WalletTopUpMethod } from '@prisma/client';
import {
  IsEnum,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  Validate,
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
  ValidateIf,
} from 'class-validator';

@ValidatorConstraint({ name: 'topUpFieldsMatchMethod' })
class TopUpFieldsMatchMethod implements ValidatorConstraintInterface {
  validate(method: WalletTopUpMethod, args: ValidationArguments): boolean {
    const body = args.object as TopUpDto;
    if (method === WalletTopUpMethod.SIMULATED_CARD) {
      return (
        typeof body.cardToken === 'string' &&
        body.cardToken.length > 0 &&
        body.customerUserId === undefined
      );
    }
    if (method === WalletTopUpMethod.AGENT_CASH) {
      return typeof body.customerUserId === 'string' && body.cardToken === undefined;
    }
    return false;
  }

  defaultMessage(): string {
    return 'Card top-ups require only cardToken; agent cash top-ups require only customerUserId';
  }
}

export class TopUpDto {
  @ApiProperty({ enum: WalletTopUpMethod })
  @IsEnum(WalletTopUpMethod)
  @Validate(TopUpFieldsMatchMethod)
  method!: WalletTopUpMethod;

  @ApiProperty({
    example: '250.00',
    description: 'Positive EGP decimal string, up to two fractional digits',
  })
  @IsString()
  @Matches(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/)
  amount!: string;

  @ApiProperty({ minLength: 1, maxLength: 160 })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  idempotencyKey!: string;

  @ApiProperty({
    required: false,
    description: 'Opaque test token used by the local simulated card authorizer; never stored',
  })
  @ValidateIf((body: TopUpDto) => body.method === WalletTopUpMethod.SIMULATED_CARD)
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  cardToken?: string;

  @ApiProperty({
    required: false,
    format: 'uuid',
    description: 'Customer account ID required for AGENT_CASH',
  })
  @ValidateIf((body: TopUpDto) => body.method === WalletTopUpMethod.AGENT_CASH)
  @IsUUID('4')
  customerUserId?: string;
}
