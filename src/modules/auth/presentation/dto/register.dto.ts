import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class RegisterDto {
  @ApiProperty({ example: 'Amina Hassan', maxLength: 120 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: '01012345678', pattern: '^01[0125]\\d{8}$', maxLength: 20 })
  @IsString()
  @Matches(/^01[0125]\d{8}$/)
  phone!: string;

  @ApiProperty({ example: 'amina@example.com', maxLength: 320, required: false })
  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  email?: string;

  @ApiProperty({ minLength: 12, maxLength: 128, format: 'password' })
  @IsString()
  @MinLength(12)
  @MaxLength(128)
  password!: string;
}
