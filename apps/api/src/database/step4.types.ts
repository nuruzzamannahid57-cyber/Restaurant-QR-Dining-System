import type {
  OrderStatus,
  SessionOrigin,
  SessionStatus,
  TableStatus,
  TrafficSource,
} from '@qrdining/shared';


/**
 * Row shapes for the floor, menu and ordering domains (step 4).
 *
 * These mirror the Prisma models field for field (camelCase, `@map` handled by the
 * driver) so the adapters stay mechanical: money is a string, timestamps are
 * `Date`, enums are string unions from `@qrdining/shared`.
 */

export interface TableRow {
  id: string;
  number: number;
  label: string | null;
  token: string;
  tokenIssuedAt: Date;
  tokenRevokedAt: Date | null;
  /** Failed seating-PIN attempts for the current lock window (server-side only). */
  activationFailCount: number;
  activationLockedUntil: Date | null;
  status: TableStatus;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface SessionRow {
  id: string;
  tableId: string;
  status: SessionStatus;
  origin: SessionOrigin;
  startedAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  closedAt: Date | null;
  clientTokenHash: string | null;
  clientTokenExpiresAt: Date | null;
  activationPinHash: string | null;
  activationPinExpiresAt: Date | null;
  activationPinUsedAt: Date | null;
  activationPinIssuedById: string | null;
  activatedAt: Date | null;
  activatedById: string | null;
  deviceFingerprint: string | null;
}

export interface SeatingRequestRow {
  id: string;
  tableId: string;
  sessionId: string | null;
  status: 'PENDING' | 'APPROVED' | 'DECLINED' | 'EXPIRED' | 'CANCELLED';
  partySize: number | null;
  note: string | null;
  source: TrafficSource;
  deviceFingerprint: string | null;
  resolvedById: string | null;
  resolvedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
}

export interface CategoryRow {
  id: string;
  nameEn: string;
  nameBn: string;
  descriptionEn: string | null;
  descriptionBn: string | null;
  imageUrl: string | null;
  sortOrder: number;
  isActive: boolean;
}

export interface MenuItemRow {
  id: string;
  categoryId: string;
  nameEn: string;
  nameBn: string;
  descriptionEn: string | null;
  descriptionBn: string | null;
  price: string;
  imageUrl: string | null;
  prepTimeMinutes: number;
  station: 'MAIN' | 'GRILL' | 'FRY' | 'BEVERAGE' | 'DESSERT';
  isVeg: boolean;
  isAvailable: boolean;
  isActive: boolean;
  availableFrom: string | null;
  availableTo: string | null;
  sortOrder: number;
  avgRating: string;
  reviewCount: number;
}

export interface SpicyOptionRow {
  id: string;
  menuItemId: string;
  nameEn: string;
  nameBn: string;
  sortOrder: number;
  isDefault: boolean;
}

export interface AddOnRow {
  id: string;
  nameEn: string;
  nameBn: string;
  price: string;
  isAvailable: boolean;
  isActive: boolean;
}

export interface OrderRow {
  id: string;
  orderNumber: number;
  businessDate: Date;
  tableId: string;
  sessionId: string;
  roundNumber: number;
  status: OrderStatus;
  notes: string | null;
  estimatedMinutes: number | null;
  estimatedReadyAt: Date | null;
  placedAt: Date;
  acceptedAt: Date | null;
  cookingAt: Date | null;
  readyAt: Date | null;
  servedAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
}

export interface OrderItemRow {
  id: string;
  orderId: string;
  menuItemId: string;
  nameEnSnapshot: string;
  nameBnSnapshot: string | null;
  unitPrice: string;
  quantity: number;
  spicyOptionId: string | null;
  spicyLabelSnapshot: string | null;
  specialNote: string | null;
  status: OrderStatus;
  estimatedMinutes: number | null;
  estimatedReadyAt: Date | null;
}

export interface OrderItemAddOnRow {
  id: string;
  orderItemId: string;
  addOnId: string | null;
  nameEnSnapshot: string;
  nameBnSnapshot: string | null;
  unitPrice: string;
  quantity: number;
}

export interface OrderStatusEventRow {
  id: string;
  orderId: string;
  orderItemId: string | null;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  changedById: string | null;
  note: string | null;
  createdAt: Date;
}

export interface WaiterCallRow {
  id: string;
  tableId: string;
  sessionId: string;
  reason: string;
  note: string | null;
  status: 'PENDING' | 'ACKED' | 'DONE' | 'CANCELLED';
  ackedById: string | null;
  ackedAt: Date | null;
  doneById: string | null;
  doneAt: Date | null;
  createdAt: Date;
}

export interface UploadRow {
  id: string;
  purpose: 'MENU_ITEM' | 'CATEGORY' | 'LOGO' | 'OTHER';
  status: 'PENDING' | 'SCANNING' | 'CLEAN' | 'INFECTED' | 'REJECTED';
  originalName: string;
  mimeType: string;
  byteSize: number;
  storageKey: string | null;
  publicUrl: string | null;
  uploadedById: string | null;
  rejectionReason: string | null;
  scannedAt: Date | null;
  createdAt: Date;
}

export interface OrderWithItems extends OrderRow {
  items: (OrderItemRow & { addOns: OrderItemAddOnRow[] })[];
}

export const BUSINESS_TIMEZONE_OFFSET_MINUTES = 360; // Asia/Dhaka, UTC+6, no DST
