import type { BillStatus, PaymentMethod, PaymentStatus, SplitType } from '@qrdining/shared';

/** Rows for bills, payments, webhook replay records and reviews (step 5). */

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
