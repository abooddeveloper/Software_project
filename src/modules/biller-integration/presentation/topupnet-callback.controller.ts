import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { TopUpNetCallbackService } from '../application/topupnet-callback.service.js';

/** Server-to-server callbacks from billers. Authenticated by HMAC signature, not JWT. */
@ApiTags('Biller callbacks')
@Controller('biller-callbacks')
export class TopUpNetCallbackController {
  constructor(private readonly callbacks: TopUpNetCallbackService) {}

  @Post('topupnet')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'TopUpNet asynchronous top-up result (HMAC-SHA256 signed)' })
  @ApiHeader({ name: 'x-topupnet-signature', required: true })
  async receive(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-topupnet-signature') signature: string | undefined,
  ): Promise<{ status: 'accepted' | 'duplicate' }> {
    const result = await this.callbacks.handle(request.rawBody, signature);
    switch (result) {
      case 'INVALID_SIGNATURE':
        throw new UnauthorizedException('Invalid callback signature');
      case 'INVALID_PAYLOAD':
        throw new BadRequestException('Invalid callback body');
      case 'DUPLICATE':
        return { status: 'duplicate' };
      default:
        return { status: 'accepted' };
    }
  }
}
