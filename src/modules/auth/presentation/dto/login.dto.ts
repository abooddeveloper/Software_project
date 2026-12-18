import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';

export class LoginDto {
  @ApiProperty({ example: '01012345678', pattern: '^01[0125]\\d{8}$' })
  @IsString()
  @Matches(/^01[0125]\d{8}$/)
  phone!: string;

  @ApiProperty({ format: 'password' })
  @IsString()
  @MaxLength(128)
  password!: string;
}
