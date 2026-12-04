import { Inject, Injectable, Logger } from '@nestjs/common';
import { toPaisa } from '@qrdining/shared';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/problem';
import { hasControlCharacter } from '../common/text';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { BillRow } from '../database/billing.types';
import { MAILER, MailerPort } from '../mail/mailer.port';
import { BillLineView, BillingService } from './billing.service';
import { renderBillPdf } from './pdf';

/**
 * E-bill by email (B5).
 *
 * Two distinct injection surfaces, both handled here:
 *
 *  * **Headers.** The address is validated as an address and rejected outright of
 *    any CR, LF or control character, and the subject is built from our own data
 *    only — never from the caller's text. A `\r\nBcc:` payload therefore cannot
 *    reach a header.
 *  * **PDF content.** Dish names and the restaurant name are customer/vendor data
 *    in a PDF content stream; `escapePdfText` escapes `\`, `(` and `)` and strips
 *    control characters. A dish called `) Tj 0 0 Td (` prints as literal text.
 *
 * Sending is recorded: a `BillEmail` row goes QUEUED → SENT/FAILED, so a receipt a
 * guest never received is visible rather than assumed.
 */
@Injectable()
export class EbillService {
  private readonly logger = new Logger(EbillService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(MAILER) private readonly mailer: MailerPort,
    private readonly billing: BillingService,
    private readonly audit: AuditService,
  ) {}

  async emailBill(
    sessionId: string,
    tableId: string,
    rawEmail: string,
  ): Promise<{ id: string; status: string }> {
    const email = validateEmail(rawEmail);
    const view = await this.billing.forSession(sessionId, tableId);
    const bill = (await this.db.bills.byId(view.id)) as BillRow;

    const record = await this.db.billEmails.create({
      billId: bill.id,
      email,
      status: 'QUEUED',
      provider: null,
      providerMessageId: null,
      consentAt: new Date(),
      error: null,
      sentAt: null,
    });

    const pdf = renderBillPdf({
      restaurantName: 'BhojonDine',
      billNumber: bill.id.slice(0, 8).toUpperCase(),
      tableLabel: tableId.slice(0, 6),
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

    try {
      const sent = await this.mailer.send({
        to: email,
        subject: `Your BhojonDine bill ${bill.id.slice(0, 8).toUpperCase()}`,
        text: `Your bill of BDT ${bill.total} is attached.\nTable ${tableId.slice(0, 6)}.`,
        attachments: [
          {
            filename: `bill-${bill.id.slice(0, 8)}.pdf`,
            content: pdf,
            contentType: 'application/pdf',
          },
        ],
      });
      const updated = await this.db.billEmails.update(record.id, {
        status: 'SENT',
        provider: 'recording',
        providerMessageId: sent.messageId,
        sentAt: new Date(),
      });
      await this.audit.record({
        action: 'bill.emailed',
        entity: 'Bill',
        entityId: bill.id,
        metadata: { emailId: updated.id, total: bill.total, bytes: pdf.length },
      });
      return { id: updated.id, status: updated.status };
    } catch (error) {
      await this.db.billEmails.update(record.id, {
        status: 'FAILED',
        error: error instanceof Error ? error.name : 'unknown',
      });
      this.logger.warn('e-bill delivery failed', { billId: bill.id });
      throw new ApiError('EMAIL_SEND_FAILED', 'The bill could not be emailed. Try again shortly.');
    }
  }

  async listForBill(billId: string) {
    return this.db.billEmails.listByBill(billId);
  }

  /** Exposed for the totals assertion in tests and for receipts that quote it. */
  static balanceOf(bill: BillRow): string {
    const due = toPaisa(bill.total) - toPaisa(bill.amountPaid);
    return (Math.max(0, due) / 100).toFixed(2);
  }
}

/**
 * Header-injection-safe validation. Anything a mail library might split on — CR,
 * LF, NUL, and the characters that end an address angle-bracket list — is refused
 * before the address is ever compared to a pattern.
 */
const EMAIL_ADDRESS = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{2,63})+$/;

export function validateEmail(raw: string): string {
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
  return value;
}
