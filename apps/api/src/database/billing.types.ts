import type { BillStatus, PaymentMethod, PaymentStatus, SplitType } from '@qrdining/shared';

/** Rows for bills, payments, webhook replay records and reviews (step 5). */

export type ReviewCreateData = Omit<ReviewRow, 'id' | 'createdAt'>;

export interface BillRow {
  id: string;
  sessionId: string;
  tableId: string;
  status: BillStatus;
  subtotal: string;
  vatPercent: string;
  vatAmount: string;
  serviceChargePercent: string;
  serviceChargeAmount: string;
  discountAmount: string;
  discountNote: string | null;
  discountApprovedById: string | null;
  discountSecondApproverId: string | null;
  total: string;
  /** The prize coupon applied to this bill, if any. */
  couponId: string | null;
  amountPaid: string;
  requestedAt: Date | null;
  paidAt: Date | null;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentRow {
  id: string;
  billId: string;
  sessionId: string;
  method: PaymentMethod;
  gateway: 'SSLCOMMERZ' | 'AAMARPAY' | 'MOCK' | 'NONE';
  status: PaymentStatus;
  amount: string;
  currency: string;
  idempotencyKey: string;
  gatewayTransactionId: string | null;
  gatewayReference: string | null;
  gatewayPayload: unknown;
  failureReason: string | null;
  splitType: SplitType;
  splitShareIndex: number | null;
  splitShareCount: number | null;
  confirmedById: string | null;
  confirmedAt: Date | null;
  paidAt: Date | null;
  expiresAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  stepUpVerified: boolean;
  attemptNumber: number;
  gatewayAmount: string | null;
  gatewayCurrency: string | null;
  amountMatches: boolean | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProcessedWebhookRow {
  id: string;
  provider: PaymentRow['gateway'];
  externalEventId: string;
  paymentId: string | null;
  payloadHash: string;
  receivedAt: Date;
  processedAt: Date | null;
}

export interface ReviewRow {
  id: string;
  type: 'DISH' | 'RESTAURANT' | 'STAFF';
  menuItemId: string | null;
  staffId: string | null;
  tableId: string | null;
  sessionId: string | null;
  orderId: string | null;
  orderItemId: string | null;
  rating: number;
  comment: string | null;
  isAnonymous: boolean;
  customerName: string | null;
  status: 'PUBLISHED' | 'HIDDEN' | 'PENDING';
  moderationReason: string | null;
  moderatedById: string | null;
  moderatedAt: Date | null;
  createdAt: Date;
}

export interface RefundRow {
  id: string;
  paymentId: string;
  billId: string;
  amount: string;
  reason: string;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'PROCESSED';
  requestedById: string;
  approvedById: string | null;
  secondApproverId: string | null;
  mfaVerified: boolean;
  providerReference: string | null;
  processedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type RefundCreateData = Omit<RefundRow, 'id' | 'createdAt' | 'updatedAt'>;
export type RefundUpdateData = Partial<Omit<RefundRow, 'id' | 'createdAt' | 'updatedAt'>>;

export interface BillEmailRow {
  id: string;
  billId: string;
  sessionId: string | null;
  deviceKey: string | null;
  email: string;
  status: 'QUEUED' | 'SENT' | 'FAILED';
  provider: string | null;
  providerMessageId: string | null;
  consentAt: Date | null;
  attempts: number;
  nextAttemptAt: Date | null;
  error: string | null;
  sentAt: Date | null;
  createdAt: Date;
}

export type BillEmailCreateData = Omit<BillEmailRow, 'id' | 'createdAt'>;

export interface ReconciliationRow {
  id: string;
  businessDate: Date;
  provider: 'SSLCOMMERZ' | 'AAMARPAY' | 'MOCK' | 'NONE';
  expectedAmount: string;
  settledAmount: string;
  currency: string;
  paymentCount: number;
  mismatchCount: number;
  status: 'RUNNING' | 'MATCHED' | 'MISMATCH' | 'FAILED';
  details: unknown;
  startedAt: Date;
  finishedAt: Date | null;
}

export type ReconciliationCreateData = Omit<ReconciliationRow, 'id' | 'startedAt'>;
