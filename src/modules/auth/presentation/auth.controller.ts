import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AuthService } from '../application/auth.service.js';
import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';

@ApiTags('authentication')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  @ApiOperation({ summary: 'Register a customer and atomically provision wallet ledger accounts' })
  @ApiResponse({ status: 201, description: 'Customer account and wallet created' })
  @ApiResponse({ status: 400, description: 'Invalid name or phone number' })
  @ApiResponse({ status: 409, description: 'Phone number already registered' })
  register(@Body() body: RegisterDto): Promise<Record<string, unknown>> {
    return this.auth.register(body);
  }

  @Post('login')
  @ApiOperation({ summary: 'Authenticate by Egyptian phone number and password' })
  @HttpCode(HttpStatus.OK)
  @ApiResponse({ status: 200, description: 'Bearer access token and safe user summary' })
  @ApiResponse({ status: 401, description: 'Invalid credentials' })
  login(@Body() body: LoginDto): Promise<Record<string, unknown>> {
    return this.auth.login(body);
  }
}
