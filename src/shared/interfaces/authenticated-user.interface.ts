import { AccountStatus, UserRole, VerificationLevel } from '@prisma/client';

export interface AuthenticatedUser {
  userId: string;
  email: string | null;
  phone?: string | null;
  name: string;
  role: UserRole;
  verificationLevel: VerificationLevel;
  status: AccountStatus;
}
