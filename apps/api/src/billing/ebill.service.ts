import { Inject, Injectable, Logger } from '@nestjs/common';
import { toPaisa } from '@qrdining/shared';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/problem';
import { hasControlCharacter } from '../common/text';
import { AppConfigService } from '../config/config.module';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { BillRow, BillEmailRow } from '../database/billing.types';
import { MAILER, MailerPort } from '../mail/mailer.port';
import { RealtimeBus, STAFF_ROOM } from '../realtime/realtime.bus';
import { BillLineView, BillingService } from './billing.service';
import { renderBillPdf } from './pdf';

/**
 * E-bill by email (B5, D-39).
 *
 * Three separate problems live here, and it helps to keep them apart.
 *
 * **1. Injection.** The address is validated as an address and rejected outright of
 * any CR, LF or control character; the subject and body are built from our own data
 * only — never from the caller's text. Dish names reach the PDF, where
 * `escapePdfText` escapes `\`, `(` and `)` and strips control characters, so a dish
 * called `) Tj 0 0 Td (` prints as text instead of emitting operators. The SMTP
 * adapter strips headers again before they leave.
 *
 * **2. Abuse.** A guest can type any address, so this endpoint is a potential spam
 * relay aimed at a stranger. It is therefore not a mail-sending endpoint at all: it
 * is a request for *one fixed document about your own paid bill*, subject to an
 * attempt budget — only for a `PAID` bill of this session, at most two sends per
 * bill (original plus one resend, ten minutes apart), at most five an hour per
 * session or device, and a daily ceiling for the restaurant.
 *
 * **3. Reliability, and the reason the guest never waits for SMTP.** Payment
 * completion must not depend on a mail server. A request writes a `QUEUED` row and
 * returns; a dispatcher leases due rows, sends them, and retries with exponential
 * backoff. The guest is told "bill saved, email pending" and can download the PDF in
 * the app; the restaurant sees pending and failed sends on the admin surface and can
 * resend by hand.
 */
@Injectable()
export class EbillService {
  private readonly logger = new Logger(EbillService.name);
  private lastAlertAt = 0;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(MAILER) private readonly mailer: MailerPort,
    private readonly billing: BillingService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
    private readonly bus: RealtimeBus,
  ) {}

  /**
   * Ask for the bill by email. Returns as soon as the request is recorded — sending
   * is the dispatcher's job, not the guest's request's.
   */
  async emailBill(
    sessionId: string,
    tableId: string,
    rawEmail: string,
    context: { deviceKey?: string | null } = {},
  ): Promise<{ id: string; status: string; deferred: boolean }> {
    const email = validateEmail(rawEmail, this.config.all.mail.blockedDomains);
    const view = await this.billing.forSession(sessionId, tableId);
    const bill = (await this.db.bills.byId(view.id)) as BillRow;

    // Only a settled bill. A guest cannot use us to mail a stranger a document we
    // generated for somebody who has not paid yet.
    if (bill.status !== 'PAID' || toPaisa(bill.amountPaid) < toPaisa(bill.total)) {
      throw new ApiError('BILL_NOT_PAID', 'Only a paid bill can be emailed.');
    }

    const now = new Date();
    const existing = await this.db.billEmails.listByBill(bill.id);
    if (existing.length >= this.config.all.mail.sendsPerBill) {
      throw new ApiError(
        'EMAIL_LIMIT_EXCEEDED',
        'This bill has already been emailed as often as we allow. Download it instead.',
      );
    }
    const last = existing
      .map((row) => row.createdAt)
      .sort((left, right) => right.getTime() - left.getTime())[0];
    const spacingMs = this.config.all.mail.resendIntervalSeconds * 1000;
    if (last && now.getTime() - last.getTime() < spacingMs) {
      const waitSeconds = Math.ceil((spacingMs - (now.getTime() - last.getTime())) / 1000);
      throw new ApiError(
        'EMAIL_RESEND_TOO_SOON',
        'That bill was just emailed. Try again in a few minutes.',
        { headers: { 'Retry-After': String(waitSeconds) } },
      );
    }

    const deviceKey = deviceKeyOf(context.deviceKey);
    const hourStart = new Date(now.getTime() - 60 * 60 * 1000);
    const [forSession, forDevice] = await Promise.all([
      this.db.billEmails.countBySessionSince(sessionId, hourStart),
      deviceKey ? this.db.billEmails.countByDeviceSince(deviceKey, hourStart) : Promise.resolve(0),
    ]);
    if (
      forSession >= this.config.all.mail.sendsPerHour ||
      forDevice >= this.config.all.mail.sendsPerHour
    ) {
      throw new ApiError(
        'EMAIL_LIMIT_EXCEEDED',
        'Too many bills have been emailed from this device. Ask a waiter for help.',
      );
    }

    const dailyReached =
      (await this.db.billEmails.countSince(startOfUtcDay(now))) >= this.config.all.mail.dailyLimit;

    const record = await this.db.billEmails.create({
      billId: bill.id,
      sessionId,
      deviceKey,
      email,
      status: 'QUEUED',
      provider: null,
      providerMessageId: null,
      consentAt: now,
      attempts: 0,
      // A deferred send waits for tomorrow's allowance rather than disappearing.
      nextAttemptAt: dailyReached ? nextUtcDay(now) : now,
      error: null,
      sentAt: null,
    });

    if (dailyReached) {
      await this.alert('mail.daily_limit_reached', {
        dailyLimit: this.config.all.mail.dailyLimit,
        emailId: record.id,
      });
      this.logger.warn('e-bill deferred: daily mail limit reached');
      return { id: record.id, status: record.status, deferred: true };
    }

    await this.audit.record({
      action: 'bill.email_queued',
      entity: 'Bill',
      entityId: bill.id,
      metadata: { emailId: record.id, total: bill.total },
    });
    return { id: record.id, status: record.status, deferred: false };
  }

  /**
   * The dispatcher's turn: lease what is due and try to send it. Exposed so tests can
   * drive it instead of waiting for a timer.
   */
  async dispatchDue(
    now: Date = new Date(),
  ): Promise<{ sent: number; failed: number; deferred: number }> {
    const leaseMs = 2 * 60 * 1000;
    const rows = await this.db.billEmails.claimDue(now, new Date(now.getTime() + leaseMs), 10);
    let sent = 0;
    let failed = 0;
    let deferred = 0;

    for (const row of rows) {
      if (
        (await this.db.billEmails.countSince(startOfUtcDay(now))) > this.config.all.mail.dailyLimit
      ) {
        await this.db.billEmails.update(row.id, { nextAttemptAt: nextUtcDay(now) });
        await this.alert('mail.daily_limit_reached', {
          dailyLimit: this.config.all.mail.dailyLimit,
        });
        deferred += 1;
        continue;
      }
      const outcome = await this.deliver(row, now);
      if (outcome === 'SENT') sent += 1;
      else if (outcome === 'FAILED') failed += 1;
      else deferred += 1;
    }
    return { sent, failed, deferred };
  }

  /** Admin: what is pending, what failed, and what went out most recently. */
  async forAdmin(limit = 50): Promise<BillEmailRow[]> {
    const [queued, failed, sent] = await Promise.all([
      this.db.billEmails.listByStatus('QUEUED', limit),
      this.db.billEmails.listByStatus('FAILED', limit),
      this.db.billEmails.listByStatus('SENT', limit),
    ]);
    return [...queued, ...failed, ...sent]
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
      .slice(0, limit);
  }

  /** Admin: send it again, subject to the same budget as the guest's own resend. */
  async resend(emailId: string, actor: { id: string }): Promise<{ id: string; status: string }> {
    const previous = await this.db.billEmails.byId(emailId);
    if (!previous) throw new ApiError('EMAIL_INVALID', 'No such e-bill.');
    const bill = await this.db.bills.byId(previous.billId);
    if (!bill) throw new ApiError('BILL_NOT_PAID', 'Only a paid bill can be emailed.');
    if (bill.status !== 'PAID' || toPaisa(bill.amountPaid) < toPaisa(bill.total)) {
      throw new ApiError('BILL_NOT_PAID', 'Only a paid bill can be emailed.');
    }
    if (previous.status === 'SENT') {
      throw new ApiError(
        'EMAIL_LIMIT_EXCEEDED',
        'That e-bill was already delivered; ask the guest to download it in the app.',
      );
    }

    const now = new Date();
    const rows = await this.db.billEmails.listByBill(previous.billId);
    if (rows.length >= this.config.all.mail.sendsPerBill) {
      throw new ApiError(
        'EMAIL_LIMIT_EXCEEDED',
        'This bill has already been emailed as often as we allow.',
      );
    }

    const record = await this.db.billEmails.create({
      billId: previous.billId,
      sessionId: previous.sessionId,
      deviceKey: previous.deviceKey,
      email: previous.email,
      status: 'QUEUED',
      provider: null,
      providerMessageId: null,
      consentAt: now,
      attempts: 0,
      nextAttemptAt: now,
      error: null,
      sentAt: null,
    });
    await this.audit.record({
      action: 'bill.email_resent',
      entity: 'Bill',
      entityId: previous.billId,
      actorId: actor.id,
      metadata: { emailId: record.id, previousId: previous.id },
    });
    return { id: record.id, status: record.status };
  }

  async listForBill(billId: string): Promise<BillEmailRow[]> {
    return this.db.billEmails.listByBill(billId);
  }

  /** Exposed for the totals assertion in tests and for receipts that quote it. */
  static balanceOf(bill: BillRow): string {
    const due = toPaisa(bill.total) - toPaisa(bill.amountPaid);
    return (Math.max(0, due) / 100).toFixed(2);
  }

  // ── delivery ──────────────────────────────────────────────────────────

  private async deliver(row: BillEmailRow, now: Date): Promise<'SENT' | 'FAILED' | 'QUEUED'> {
    const bill = await this.db.bills.byId(row.billId);
    if (!bill) {
      await this.db.billEmails.update(row.id, {
        status: 'FAILED',
        error: 'BillMissing',
        attempts: row.attempts + 1,
        nextAttemptAt: null,
      });
      return 'FAILED';
    }

    try {
      const pdf = await this.renderPdf(bill);
      const sent = await this.mailer.send({
        to: row.email,
        subject: `Your BhojonDine bill ${bill.id.slice(0, 8).toUpperCase()}`,
        text: billText(bill),
        attachments: [
          {
            filename: `bill-${bill.id.slice(0, 8)}.pdf`,
            content: pdf,
            contentType: 'application/pdf',
          },
        ],
      });
      await this.db.billEmails.update(row.id, {
        status: 'SENT',
        provider: this.mailer.provider,
        providerMessageId: sent.messageId,
        sentAt: new Date(),
        attempts: row.attempts + 1,
        nextAttemptAt: null,
        error: null,
      });
      await this.audit.record({
        action: 'bill.emailed',
        entity: 'Bill',
        entityId: bill.id,
        metadata: { emailId: row.id, total: bill.total, bytes: pdf.length },
      });
      return 'SENT';
    } catch (error) {
      // The address and the body are never written to the log or the row: the error
      // is reduced to a class name, which is enough to decide a retry.
      const attempts = row.attempts + 1;
      const exhausted = attempts >= this.config.all.mail.maxAttempts;
      await this.db.billEmails.update(row.id, {
        status: exhausted ? 'FAILED' : 'QUEUED',
        attempts,
        error: error instanceof Error ? error.name : 'unknown',
        nextAttemptAt: exhausted ? null : new Date(now.getTime() + backoffMs(attempts)),
      });
      if (exhausted) {
        this.logger.warn('e-bill delivery gave up', { emailId: row.id, attempts });
        await this.alert('mail.delivery_failed', { emailId: row.id, attempts });
      }
      return exhausted ? 'FAILED' : 'QUEUED';
    }
  }

  private async renderPdf(bill: BillRow): Promise<Buffer> {
    const view = await this.billing.forSession(bill.sessionId, bill.tableId);
    return renderBillPdf({
      restaurantName: 'BhojonDine',
      billNumber: bill.id.slice(0, 8).toUpperCase(),
      tableLabel: bill.tableId.slice(0, 6),
      issuedAt: bill.createdAt,
      currency: 'BDT',
      lines: view.lines.map((line: BillLineView) => ({
        name: line.nameEn,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        lineTotal: line.lineTotal,
      })),
      subtotal: bill.subtotal,
      vatPercent: bill.vatPercent,
      vatAmount: bill.vatAmount,
      serviceChargePercent: bill.serviceChargePercent,
      serviceChargeAmount: bill.serviceChargeAmount,
      discountAmount: bill.discountAmount,
      total: bill.total,
      amountPaid: bill.amountPaid,
      footer: `Payments recorded against this bill: BDT ${bill.amountPaid}. Thank you.`,
    });
  }

  private async alert(action: string, detail: Record<string, unknown>): Promise<void> {
    const now = Date.now();
    if (now - this.lastAlertAt < 15 * 60 * 1000) return;
    this.lastAlertAt = now;
    this.bus.publish({ room: STAFF_ROOM, event: action, payload: detail });
    await this.audit.record({ action, entity: 'BillEmail', entityId: null, metadata: detail });
  }
}

/**
 * The fixed body. Built from numbers and our own strings only — no dish names, no
 * guest input — because everything a guest can influence is already available, and
 * escaped, inside the PDF.
 */
function billText(bill: BillRow): string {
  return [
    'Thank you for dining with us.',
    '',
    `Bill ${bill.id.slice(0, 8).toUpperCase()}`,
    `Total: BDT ${bill.total}`,
    `Paid: BDT ${bill.amountPaid}`,
    '',
    'The itemised bill is attached as a PDF.',
  ].join('\n');
}

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function nextUtcDay(date: Date): Date {
  return new Date(startOfUtcDay(date).getTime() + 24 * 60 * 60 * 1000);
}

/** 1 min, 2, 4, 8… capped at an hour: an outage should not become a hammer. */
export function backoffMs(attempts: number): number {
  return Math.min(60 * 60 * 1000, 60 * 1000 * 2 ** Math.max(0, attempts - 1));
}

function deviceKeyOf(header: string | null | undefined): string | null {
  const candidate = (header ?? '').trim();
  return /^[A-Za-z0-9_-]{8,64}$/.test(candidate) ? `dev:${candidate}` : null;
}

/**
 * Header-injection-safe validation and normalisation. Anything a mail library might
 * split on — CR, LF, NUL, and the characters that end an address angle-bracket list
 * — is refused before the address is ever compared to a pattern.
 */
const EMAIL_ADDRESS = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{2,63})+$/;

export function validateEmail(raw: string, blockedDomains: readonly string[] = []): string {
  const value = (raw ?? '').trim();
  if (value.length === 0 || value.length > 254) {
    throw new ApiError('EMAIL_INVALID', 'Enter a valid email address.');
  }
  if (hasControlCharacter(value) || /[<>",;\\]/.test(value)) {
    throw new ApiError(
      'EMAIL_HEADER_INVALID',
      'The email address contains characters that are not allowed.',
    );
  }
  const [local, domain] = value.split('@');
  if (!local || !domain || !EMAIL_ADDRESS.test(value)) {
    throw new ApiError('EMAIL_INVALID', 'Enter a valid email address.');
  }
  // Normalised: the domain is case-insensitive by definition, and lower-casing the
  // whole address stops `Guest@Example.com` and `guest@example.com` counting as two
  // different senders in the per-device budget.
  const normalised = `${local.toLowerCase()}@${domain.toLowerCase()}`;
  if (blockedDomains.some((blocked) => normalised.endsWith(`@${blocked.toLowerCase()}`))) {
    throw new ApiError(
      'EMAIL_DOMAIN_NOT_ALLOWED',
      'That email provider cannot receive bills. Use another address.',
    );
  }
  return normalised;
}
