/** Rows for game rooms, moves and prize coupons (step 6). */

export type GameCode = 'TICTACTOE' | 'TRIVIA' | 'RPS' | 'MEMORY';

export type GameRoomStatus = 'OPEN' | 'IN_PROGRESS' | 'FINISHED' | 'CLOSED';
export type GamePlayerResult = 'NONE' | 'WIN' | 'LOSS' | 'DRAW';

export interface GameRow {
  id: string;
  code: string;
  nameEn: string;
  nameBn: string;
  descriptionEn: string | null;
  descriptionBn: string | null;
  minPlayers: number;
  maxPlayers: number;
  isActive: boolean;
  sortOrder: number;
}

export type GameCreateData = Omit<GameRow, 'id'>;

export interface GameRoomRow {
  id: string;
  code: string;
  gameId: string;
  hostTableId: string;
  status: GameRoomStatus;
  /** The authoritative board/round state; see `games/engine.ts`. */
  state: unknown;
  winnerTableId: string | null;
  createdAt: Date;
  updatedAt?: Date;
  startedAt: Date | null;
  endedAt: Date | null;
}

export type GameRoomCreateData = Omit<
  GameRoomRow,
  'id' | 'createdAt' | 'startedAt' | 'endedAt' | 'winnerTableId' | 'status' | 'updatedAt'
> & {
  status?: GameRoomStatus;
  startedAt?: Date | null;
  endedAt?: Date | null;
};

export interface GamePlayerRow {
  id: string;
  roomId: string;
  tableId: string;
  sessionId: string | null;
  score: number;
  result: GamePlayerResult;
  joinedAt: Date;
  leftAt: Date | null;
}

export type GamePlayerCreateData = Omit<
  GamePlayerRow,
  'id' | 'joinedAt' | 'leftAt' | 'score' | 'result'
> & {
  score?: number;
  result?: GamePlayerResult;
  joinedAt?: Date;
};

export interface GameMoveRow {
  id: string;
  roomId: string;
  playerId: string;
  moveNumber: number;
  payload: unknown;
  createdAt: Date;
}

export type GameMoveCreateData = Omit<GameMoveRow, 'id' | 'createdAt'> & { createdAt?: Date };

export interface CouponRow {
  id: string;
  code: string;
  titleEn: string;
  titleBn: string | null;
  descriptionEn: string | null;
  descriptionBn: string | null;
  discountType: 'PERCENT' | 'FLAT';
  /** Decimal money string, like every other amount in the system. */
  discountValue: string;
  isActive: boolean;
  validFrom: Date | null;
  validTo: Date | null;
  issuedToTableId: string | null;
  /** The visit the prize belongs to — redemption is only valid on its bill. */
  issuedToSessionId: string | null;
  /** The finished room that produced it; unique, so a room pays out once. */
  issuedForRoomId: string | null;
  /** Policy snapshot at issue time, so a later settings change cannot inflate it. */
  minBillAmount: string;
  maxDiscountAmount: string;
  issuedAt: Date | null;
  redeemedAt: Date | null;
  redeemedOnBillId: string | null;
  reversedAt: Date | null;
  createdAt: Date;
}

export type CouponCreateData = Omit<CouponRow, 'id' | 'createdAt'> & { createdAt?: Date };
