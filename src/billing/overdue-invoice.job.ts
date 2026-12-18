import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { getVietnamDateParts } from '../classes/vietnam-time';
import { PrismaService } from '../prisma/prisma.service';

const OVERDUE_CHECK_INTERVAL_MS = 24 * 3_600_000;

/**
 * Daily invoice aging (plan 7.5): UNPAID invoices past their due date (in
 * Asia/Ho_Chi_Minh calendar date) become OVERDUE. PAID/CANCELLED/REFUNDED
 * invoices are never touched, and the flip is one-way — settlements only ever
 * move OVERDUE to PAID.
 */
@Injectable()
export class OverdueInvoiceJob implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    await this.markOverdue();
    this.timer = setInterval(() => void this.markOverdue(), OVERDUE_CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private async markOverdue(): Promise<void> {
    try {
      const vnToday = getVietnamDateParts(new Date());
      const vnTodayUtcMidnight = new Date(Date.UTC(vnToday.year, vnToday.month - 1, vnToday.day));
      await this.prisma.invoice.updateMany({
        where: { status: 'UNPAID', dueDate: { lt: vnTodayUtcMidnight } },
        data: { status: 'OVERDUE' },
      });
    } catch {
      // Aging is opportunistic; the next daily interval retries.
    }
  }
}
