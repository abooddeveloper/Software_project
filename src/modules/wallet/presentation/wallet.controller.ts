import { Body, Controller, Get, Inject, Post, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { CurrentUser } from '../../../shared/decorators/current-user.decorator.js';
import { ActiveAccountGuard } from '../../../shared/guards/active-account.guard.js';
import { JwtAuthGuard } from '../../../shared/guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../../../shared/interfaces/authenticated-user.interface.js';
import { WALLET_SERVICE } from '../../../shared/interfaces/wallet-public-service.interface.js';
import type { WalletService } from '../../../shared/interfaces/wallet-public-service.interface.js';
import { TopUpDto } from './dto/top-up.dto.js';
import { TopUpResponseDto } from './dto/top-up-response.dto.js';
import { WalletBalanceResponseDto } from './dto/wallet-balance-response.dto.js';
import { WalletHistoryQueryDto } from './dto/wallet-history-query.dto.js';
import { WalletTransactionResponseDto } from './dto/wallet-transaction-response.dto.js';
import { Roles } from '../../../shared/decorators/roles.decorator.js';
import { RolesGuard } from '../../../shared/guards/roles.guard.js';
import { UserRole } from '@prisma/client';
import { AgentWalletFundingDto } from './dto/agent-wallet-funding.dto.js';

@ApiTags('wallet')
@ApiBearerAuth()
@ApiExtraModels(WalletTransactionResponseDto)
@Controller('wallet')
@UseGuards(JwtAuthGuard, ActiveAccountGuard)
export class WalletController {
  constructor(@Inject(WALLET_SERVICE) private readonly wallet: WalletService) {}

  @Get()
  @ApiOperation({ summary: 'Get available, held, and total wallet balances' })
  @ApiOkResponse({ type: WalletBalanceResponseDto })
  getBalance(@CurrentUser() user: AuthenticatedUser) {
    return this.wallet.getBalance(user.userId);
  }

  @Get('transactions')
  @ApiOperation({ summary: 'List wallet transactions with cursor pagination and filters' })
  @ApiOkResponse({
    schema: {
      type: 'object',
      properties: {
        items: { type: 'array', items: { $ref: getSchemaPath(WalletTransactionResponseDto) } },
        nextCursor: { type: 'string', nullable: true },
      },
    },
  })
  getTransactionHistory(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: WalletHistoryQueryDto,
  ) {
    return this.wallet.getTransactionHistory(user.userId, query);
  }

  @Post('topups')
  @ApiOperation({
    summary: 'Top up a wallet by simulated card or authorized agent cash',
    description:
      'Card authorization is simulated locally. Agent cash top-ups require an AGENT token and a customerUserId.',
  })
  @ApiCreatedResponse({ type: TopUpResponseDto })
  topUp(@CurrentUser() user: AuthenticatedUser, @Body() body: TopUpDto) {
    return this.wallet.topUp({
      actorUserId: user.userId,
      actorRole: user.role as 'CUSTOMER' | 'AGENT',
      method: body.method,
      amount: body.amount,
      idempotencyKey: body.idempotencyKey,
      cardToken: body.cardToken,
      customerUserId: body.customerUserId,
    });
  }

  @Post('agent-funding')
  @UseGuards(RolesGuard)
  @Roles(UserRole.AGENT)
  @ApiOperation({
    summary: 'Fund the authenticated agent wallet through the simulated system funding source',
  })
  @ApiCreatedResponse({
    description: 'Agent wallet funded with an auditable balanced ledger posting',
  })
  fundAgentWallet(@CurrentUser() user: AuthenticatedUser, @Body() body: AgentWalletFundingDto) {
    return this.wallet.fundAgentWallet({
      actorUserId: user.userId,
      amount: body.amount,
      idempotencyKey: body.idempotencyKey,
    });
  }
}
