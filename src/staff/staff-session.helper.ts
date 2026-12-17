import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { isValidPhone, normalizePhone } from '../auth/domain/identifier';
import type { PrismaService } from '../prisma/prisma.service';

export function validateOptionalPhone(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined || raw === null) {
    return raw;
  }
  const normalized = normalizePhone(raw);
  if (!isValidPhone(normalized)) {
    throw new BadRequestException('Invalid phone number format');
  }
  return normalized;
}

export async function assertPhoneCapForPerson(
  prisma: PrismaService,
  maxAccountsPerPhone: number,
  phone: string,
  excludePersonId: string,
): Promise<void> {
  const count = await prisma.user.count({
    where: {
      deletedAt: null,
      isActive: true,
      person: { phone, id: { not: excludePersonId } },
    },
  });
  if (count >= maxAccountsPerPhone) {
    throw new BadRequestException('Phone number is linked to too many accounts');
  }
}

/**
 * Suspends a staff member's linked login account and revokes every active
 * session/refresh token inside the caller's transaction, bumping pwdVersion so
 * existing access tokens fail immediately.
 */
export async function suspendLinkedUserTx(
  tx: Prisma.TransactionClient,
  userId: string,
  clearWardId = false,
): Promise<void> {
  await tx.user.update({
    where: { id: userId },
    data: {
      isActive: false,
      pwdVersion: { increment: 1 },
      ...(clearWardId ? { wardId: null } : {}),
    },
  });
  await tx.session.updateMany({
    where: { userId, revoked: false },
    data: { revoked: true },
  });
  await tx.refreshToken.updateMany({
    where: { userId, revoked: false },
    data: { revoked: true },
  });
}
