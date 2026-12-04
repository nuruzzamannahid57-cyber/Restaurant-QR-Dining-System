import type { MenuItemRow, SeatingRequestRow, SessionRow, TableRow } from '../database/step4.types';

/** What a guest's phone is allowed to know about the table it is sitting at. */
export interface TableBootstrapView {
  readonly restaurant: {
    readonly nameEn: string;
    readonly nameBn: string;
    readonly currency: 'BDT';
  };
  readonly table: { readonly number: number; readonly label: string | null };
  readonly session: { readonly active: boolean; readonly requiresPin: boolean };
  readonly acceptanceMode: 'STAFF_OPEN' | 'GUEST_PIN';
}

export interface GuestSessionView {
  readonly sessionId: string;
  readonly table: { readonly id: string; readonly number: number; readonly label: string | null };
  readonly startedAt: string;
  readonly expiresAt: string;
  readonly status: SessionRow['status'];
}

export interface FloorTableView {
  readonly id: string;
  readonly number: number;
  readonly label: string | null;
  readonly status: TableRow['status'];
  readonly isActive: boolean;
  readonly qrRevoked: boolean;
  readonly sessionId: string | null;
  readonly seatedAt: string | null;
  readonly waitingSeatingRequests: number;
  readonly oldestSeatingRequestAt: string | null;
}

export interface StaffSessionView extends GuestSessionView {
  readonly origin: SessionRow['origin'];
  readonly clientTokenExpiresAt: string | null;
}

export interface SeatingRequestView {
  readonly id: string;
  readonly tableId: string;
  readonly tableNumber: number;
  readonly partySize: number | null;
  readonly note: string | null;
  readonly status: SeatingRequestRow['status'];
  readonly source: SeatingRequestRow['source'];
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface MenuItemView {
  readonly id: string;
  readonly categoryId: string;
  readonly nameEn: string;
  readonly nameBn: string;
  readonly descriptionEn: string | null;
  readonly descriptionBn: string | null;
  readonly price: string;
  readonly imageUrl: string | null;
  readonly prepTimeMinutes: number;
  readonly station: MenuItemRow['station'];
  readonly isVeg: boolean;
  readonly isAvailable: boolean;
  readonly availableNow: boolean;
  readonly availableFrom: string | null;
  readonly availableTo: string | null;
  readonly avgRating: string;
  readonly reviewCount: number;
  readonly spicyOptions: { id: string; nameEn: string; nameBn: string; isDefault: boolean }[];
  readonly addOns: { id: string; nameEn: string; nameBn: string; price: string }[];
}
