/** The API shapes these screens read. Kept in one place so a contract change is a compile error. */

export interface MenuItem {
  id: string;
  categoryId: string;
  nameEn: string;
  nameBn: string;
  descriptionEn: string | null;
  descriptionBn: string | null;
  price: string;
  imageUrl: string | null;
  prepTimeMinutes: number;
  station: string;
  isVeg: boolean;
  isAvailable: boolean;
  availableNow: boolean;
  avgRating: string;
  reviewCount: number;
  spicyOptions: { id: string; nameEn: string; nameBn: string; isDefault: boolean }[];
  addOns: { id: string; nameEn: string; nameBn: string; price: string }[];
}

export interface MenuCategory {
  id: string;
  nameEn: string;
  nameBn: string;
  descriptionEn: string | null;
  descriptionBn: string | null;
  imageUrl: string | null;
  items: MenuItem[];
}

export type OrderStatus = 'PLACED' | 'ACCEPTED' | 'COOKING' | 'READY' | 'SERVED' | 'CANCELLED';

export interface OrderLine {
  id: string;
  nameEnSnapshot: string;
  nameBnSnapshot: string | null;
  quantity: number;
  lineTotal: string;
  status: OrderStatus | string;
  spicyLabelSnapshot: string | null;
  specialNote: string | null;
  addOns: {
    id: string;
    nameEnSnapshot: string;
    nameBnSnapshot: string | null;
    unitPrice: string;
    quantity: number;
  }[];
}

export interface Order {
  id: string;
  orderNumber: number;
  roundNumber: number;
  status: OrderStatus;
  placedAt: string;
  estimatedReadyAt: string | null;
  estimatedMinutes: number | null;
  items: OrderLine[];
  total: string;
}

export interface Bill {
  id: string;
  status: 'OPEN' | 'REQUESTED' | 'PARTIALLY_PAID' | 'PAID' | 'CLOSED' | 'VOID';
  subtotal: string;
  vatPercent: string;
  vatAmount: string;
  serviceChargePercent: string;
  serviceChargeAmount: string;
  discountAmount: string;
  total: string;
  amountPaid: string;
  lines: {
    id: string;
    nameEn: string;
    nameBn: string | null;
    quantity: number;
    lineTotal: string;
  }[];
}

export interface Payment {
  id: string;
  method: 'CASH' | 'BKASH' | 'NAGAD' | 'ROCKET' | 'CARD' | 'BANK';
  status:
    | 'INITIATED'
    | 'PENDING'
    | 'SUCCESS'
    | 'FAILED'
    | 'CANCELLED'
    | 'REFUNDED'
    | 'PARTIALLY_REFUNDED';
  amount: string;
  gateway: string;
}

export interface GameLobbyItem {
  code: string;
  name: { en: string; bn: string };
  players: number;
  maxPlayers: number;
  enabled?: boolean;
}

export interface GameRoomView {
  id: string;
  code: string;
  gameCode: string;
  game: { code: string; name: { en: string; bn: string } };
  status: 'OPEN' | 'IN_PROGRESS' | 'FINISHED' | 'ABANDONED';
  yourSeat: number | null;
  players: {
    tableId: string;
    tableNumber: number;
    score: number;
    result: string;
    isYou: boolean;
  }[];
  state: Record<string, unknown> | null;
  question?: {
    id: string;
    promptEn: string;
    promptBn: string;
    options: { key: string; textEn: string; textBn: string }[];
  };
  winnerTableId: string | null;
  createdAt: string;
}

export interface WaiterCall {
  id: string;
  status: 'PENDING' | 'ACKNOWLEDGED' | 'DONE' | 'EXPIRED';
  reason: string | null;
  createdAt: string;
  tableNumber?: number;
}

export interface FloorTable {
  id: string;
  number: number;
  label: string | null;
  status: 'FREE' | 'OCCUPIED' | 'BOOKED' | 'BILL_REQUESTED';
  sessionId?: string | null;
}

export interface KitchenTicket {
  id: string;
  orderNumber: number;
  tableNumber: number;
  status: OrderStatus;
  placedAt: string;
  estimatedReadyAt: string | null;
  items: {
    id: string;
    nameEnSnapshot: string;
    nameBnSnapshot: string | null;
    quantity: number;
    status: string;
    specialNote: string | null;
  }[];
}
