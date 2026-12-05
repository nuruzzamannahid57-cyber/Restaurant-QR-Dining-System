/**
 * The server-authoritative rules for the four game-room games.
 *
 * Everything here is pure: a state value and a move come in, a new state comes
 * out. The service layer decides *who* may move (seat, room membership, status);
 * this module decides *whether the move is legal* and what it does. That split
 * is what makes "illegal move mutates nothing" testable without a database.
 */
import type { GameCode } from '../database/games.types';

export const TRIVIA_QUESTION_COUNT = 5;
export const RPS_ROUNDS_TO_WIN = 2;
export const MEMORY_ROWS = 4;
export const MEMORY_COLS = 4;

export type RpsChoice = 'ROCK' | 'PAPER' | 'SCISSORS';

export interface TicTacToeState {
  readonly game: 'TICTACTOE';
  /** 0 = empty, 1 = seat 0, 2 = seat 1. */
  readonly board: readonly number[];
  readonly turn: number;
}

export interface RpsState {
  readonly game: 'RPS';
  readonly round: number;
  readonly wins: readonly [number, number];
  /** A pick is hidden from the other seat until both have picked. */
  readonly picks: readonly [RpsChoice | null, RpsChoice | null];
  readonly lastRound: {
    readonly picks: readonly [RpsChoice, RpsChoice];
    readonly winner: number | null;
  } | null;
}

export interface TriviaState {
  readonly game: 'TRIVIA';
  readonly round: number;
  readonly total: number;
  /** Question ids, in the order they are asked. */
  readonly questions: readonly string[];
  readonly answers: readonly (number | null)[];
  readonly scores: readonly [number, number];
  readonly lastOutcome: readonly (boolean | null)[];
  /** Never leaves the server before both seats answered — see `publicState`. */
  readonly correctIndex: number;
}

export interface MemoryState {
  readonly game: 'MEMORY';
  /** 16 values, 8 pairs, shuffled once at start. Server-side only. */
  readonly deck: readonly number[];
  /** Face-up card indices (0–2 entries). */
  readonly revealed: readonly number[];
  readonly matched: readonly number[];
  readonly scores: readonly [number, number];
  readonly turn: number;
}

export type GameState = TicTacToeState | RpsState | TriviaState | MemoryState;

export interface MoveResult {
  readonly state: GameState;
  readonly finished: boolean;
  readonly winner: number | null;
}

export class IllegalMove extends Error {
  constructor(
    readonly reason: 'NOT_YOUR_TURN' | 'ILLEGAL_MOVE',
    message: string,
  ) {
    super(message);
    this.name = 'IllegalMove';
  }
}

export type RandomSource = () => number;

const defaultRandom: RandomSource = () => Math.random();

function shuffle<T>(values: readonly T[], random: RandomSource): T[] {
  const copy = [...values];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

// ── tic-tac-toe ────────────────────────────────────────────────────────

const WIN_LINES: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

function ticTacToeWinner(board: readonly number[]): number | null {
  for (const [a, b, c] of WIN_LINES) {
    const value = board[a]!;
    if (value !== 0 && value === board[b] && value === board[c]) return value - 1;
  }
  return null;
}

function applyTicTacToe(state: TicTacToeState, seat: number, move: unknown): MoveResult {
  if (seat !== state.turn) throw new IllegalMove('NOT_YOUR_TURN', 'It is the other table’s turn.');
  const cell = (move as { cell?: unknown } | null)?.cell;
  if (typeof cell !== 'number' || !Number.isInteger(cell) || cell < 0 || cell > 8) {
    throw new IllegalMove('ILLEGAL_MOVE', 'cell must be an integer 0–8.');
  }
  if (state.board[cell] !== 0) throw new IllegalMove('ILLEGAL_MOVE', 'That square is taken.');

  // Written with `map`, not `board[cell] = …`: the index comes from the request,
  // and building a new array keeps the write out of CodeQL's tainted-property path
  // even though the bounds check above already made it safe.
  const board = state.board.map((value, index) => (index === cell ? seat + 1 : value));
  const winner = ticTacToeWinner(board);
  const full = board.every((value) => value !== 0);
  return {
    state: { game: 'TICTACTOE', board, turn: full || winner !== null ? state.turn : 1 - seat },
    finished: winner !== null || full,
    winner,
  };
}

// ── rock-paper-scissors ────────────────────────────────────────────────

const BEATS: Record<RpsChoice, RpsChoice> = {
  ROCK: 'SCISSORS',
  PAPER: 'ROCK',
  SCISSORS: 'PAPER',
};

function rpsRoundWinner(a: RpsChoice, b: RpsChoice): number | null {
  if (a === b) return null;
  return BEATS[a] === b ? 0 : 1;
}

function applyRps(state: RpsState, seat: number, move: unknown): MoveResult {
  const choice = (move as { choice?: unknown } | null)?.choice;
  if (choice !== 'ROCK' && choice !== 'PAPER' && choice !== 'SCISSORS') {
    throw new IllegalMove('ILLEGAL_MOVE', 'choice must be ROCK, PAPER or SCISSORS.');
  }
  if (state.picks[seat] !== null)
    throw new IllegalMove('ILLEGAL_MOVE', 'You already picked this round.');

  const picks: [RpsChoice | null, RpsChoice | null] = [state.picks[0], state.picks[1]];
  picks[seat] = choice;
  if (picks[0] === null || picks[1] === null) {
    return {
      state: { ...state, picks },
      finished: false,
      winner: null,
    };
  }

  const [a, b] = picks as [RpsChoice, RpsChoice];
  const roundWinner = rpsRoundWinner(a, b);
  const wins: [number, number] = [state.wins[0], state.wins[1]];
  if (roundWinner === 0) wins[0] += 1;
  if (roundWinner === 1) wins[1] += 1;
  const champion = wins[0] >= RPS_ROUNDS_TO_WIN ? 0 : wins[1] >= RPS_ROUNDS_TO_WIN ? 1 : null;
  const finished = champion !== null || state.round >= 3;
  return {
    state: {
      game: 'RPS',
      round: finished ? state.round : state.round + 1,
      wins,
      picks: [null, null],
      lastRound: { picks: [a, b], winner: roundWinner },
    },
    finished,
    winner: champion,
  };
}

// ── trivia ─────────────────────────────────────────────────────────────

function applyTrivia(
  state: TriviaState,
  seat: number,
  move: unknown,
  questions: readonly { id: string; correctIndex: number }[],
): MoveResult {
  const answer = (move as { answer?: unknown } | null)?.answer;
  if (typeof answer !== 'number' || !Number.isInteger(answer) || answer < 0 || answer > 3) {
    throw new IllegalMove('ILLEGAL_MOVE', 'answer must be an integer 0–3.');
  }
  if (state.answers[seat] !== null) throw new IllegalMove('ILLEGAL_MOVE', 'You already answered.');

  const answers: (number | null)[] = [...state.answers];
  answers[seat] = answer;
  if (answers[0] === null || answers[1] === null) {
    return { state: { ...state, answers }, finished: false, winner: null };
  }

  const correctIndex = state.correctIndex;
  const scores: [number, number] = [state.scores[0], state.scores[1]];
  const lastOutcome: (boolean | null)[] = [
    answers[0] === correctIndex,
    answers[1] === correctIndex,
  ];
  if (lastOutcome[0]) scores[0] += 1;
  if (lastOutcome[1]) scores[1] += 1;

  const isLast = state.round + 1 >= state.total;
  const nextQuestion = questions.find(
    (question) => question.id === state.questions[state.round + 1],
  );
  return {
    state: {
      game: 'TRIVIA',
      round: isLast ? state.round : state.round + 1,
      total: state.total,
      questions: state.questions,
      answers: [null, null],
      scores,
      lastOutcome,
      correctIndex: isLast ? correctIndex : (nextQuestion?.correctIndex ?? 0),
    },
    finished: isLast,
    winner: isLast ? (scores[0] === scores[1] ? null : scores[0] > scores[1] ? 0 : 1) : null,
  };
}

// ── memory match ───────────────────────────────────────────────────────

function applyMemory(state: MemoryState, seat: number, move: unknown): MoveResult {
  const card = (move as { card?: unknown } | null)?.card;
  if (
    typeof card !== 'number' ||
    !Number.isInteger(card) ||
    card < 0 ||
    card >= state.deck.length
  ) {
    throw new IllegalMove('ILLEGAL_MOVE', 'card must be an integer within the board.');
  }
  if (state.matched.includes(card))
    throw new IllegalMove('ILLEGAL_MOVE', 'That pair is already matched.');

  let revealed = [...state.revealed];
  // A pending mismatch is cleared by the next flip, which belongs to whichever
  // seat is moving now — the mismatch already handed the turn over.
  const pendingMismatch = revealed.length === 2;
  if (pendingMismatch) revealed = [];
  // A pending mismatch belongs to the opponent: `turn` already moved on when the
  // mismatch was recorded, so only that table may clear the board.
  void pendingMismatch;
  const turn = state.turn;
  if (turn !== seat) throw new IllegalMove('NOT_YOUR_TURN', 'It is the other table’s turn.');
  if (revealed.includes(card))
    throw new IllegalMove('ILLEGAL_MOVE', 'That card is already face up.');

  revealed.push(card);
  const scores: [number, number] = [state.scores[0], state.scores[1]];
  let matched = [...state.matched];

  if (revealed.length === 2 && state.deck[revealed[0]!] === state.deck[revealed[1]!]) {
    matched = [...matched, ...revealed];
    scores[seat] = (scores[seat] ?? 0) + 1;
    revealed = [];
  }

  const finished = matched.length === state.deck.length;
  const winner = finished ? (scores[0] === scores[1] ? null : scores[0] > scores[1] ? 0 : 1) : null;
  return {
    state: {
      game: 'MEMORY',
      deck: state.deck,
      revealed,
      matched,
      scores,
      // A match keeps the turn; a mismatch leaves the two cards up until the
      // opponent flips, which is when `revealed` is cleared above.
      turn: revealed.length === 2 ? 1 - seat : seat,
    },
    finished,
    winner,
  };
}

// ── dispatch ───────────────────────────────────────────────────────────

export interface TriviaQuestionRef {
  id: string;
  correctIndex: number;
}

export function initialState(
  code: GameCode,
  triviaQuestions: readonly TriviaQuestionRef[],
  random: RandomSource = defaultRandom,
): GameState {
  switch (code) {
    case 'TICTACTOE':
      return { game: 'TICTACTOE', board: [0, 0, 0, 0, 0, 0, 0, 0, 0], turn: 0 };
    case 'RPS':
      return { game: 'RPS', round: 1, wins: [0, 0], picks: [null, null], lastRound: null };
    case 'TRIVIA': {
      if (triviaQuestions.length < TRIVIA_QUESTION_COUNT) {
        throw new Error('The trivia bank is smaller than one round.');
      }
      const picked = shuffle(triviaQuestions, random).slice(0, TRIVIA_QUESTION_COUNT);
      return {
        game: 'TRIVIA',
        round: 0,
        total: TRIVIA_QUESTION_COUNT,
        questions: picked.map((question) => question.id),
        answers: [null, null],
        scores: [0, 0],
        lastOutcome: [null, null],
        correctIndex: picked[0]!.correctIndex,
      };
    }
    case 'MEMORY': {
      const deck = shuffle(
        Array.from({ length: (MEMORY_ROWS * MEMORY_COLS) / 2 }, (_, pair) => [pair, pair]).flat(),
        random,
      );
      return { game: 'MEMORY', deck, revealed: [], matched: [], scores: [0, 0], turn: 0 };
    }
    default:
      throw new Error(`Unknown game ${String(code)}`);
  }
}

export function applyMove(
  state: GameState,
  seat: number,
  move: unknown,
  triviaQuestions: readonly TriviaQuestionRef[] = [],
): MoveResult {
  switch (state.game) {
    case 'TICTACTOE':
      return applyTicTacToe(state, seat, move);
    case 'RPS':
      return applyRps(state, seat, move);
    case 'TRIVIA':
      return applyTrivia(state, seat, move, triviaQuestions);
    case 'MEMORY':
      return applyMemory(state, seat, move);
    default:
      throw new Error('Unknown state');
  }
}

/**
 * The state as it may be broadcast to the whole room. Unlike `publicState` this
 * is not tailored to one seat, so anything seat-private (an RPS pick before the
 * other table has chosen, whether a table has answered) is withheld from
 * everybody rather than guessed at.
 */
export function broadcastState(state: GameState): Record<string, unknown> {
  switch (state.game) {
    case 'TICTACTOE':
      return { ...state };
    case 'RPS':
      return {
        game: state.game,
        round: state.round,
        wins: state.wins,
        lastRound: state.lastRound,
        bothPicked: state.picks[0] !== null && state.picks[1] !== null,
      };
    case 'TRIVIA':
      return {
        game: state.game,
        round: state.round,
        total: state.total,
        questionId: state.questions[state.round] ?? null,
        scores: state.scores,
        lastOutcome: state.lastOutcome,
        bothAnswered: state.answers[0] !== null && state.answers[1] !== null,
      };
    case 'MEMORY':
      return {
        game: state.game,
        rows: MEMORY_ROWS,
        cols: MEMORY_COLS,
        cards: state.deck.map((value, index) =>
          state.matched.includes(index) || state.revealed.includes(index) ? value : null,
        ),
        revealed: state.revealed,
        matched: state.matched,
        scores: state.scores,
        turn: state.turn,
      };
    default:
      return {};
  }
}

export function isGameState(value: unknown): value is GameState {
  return (
    typeof value === 'object' &&
    value !== null &&
    ['TICTACTOE', 'RPS', 'TRIVIA', 'MEMORY'].includes((value as { game?: string }).game ?? '')
  );
}

/**
 * The state as a player may see it. Two things never leave the server early:
 * the opponent's rock-paper-scissors pick, and the trivia answer key. Memory
 * card faces are hidden until they are flipped or matched.
 */
export function publicState(state: GameState, seat: number): Record<string, unknown> {
  switch (state.game) {
    case 'TICTACTOE':
      return { ...state };
    case 'RPS': {
      const both = state.picks[0] !== null && state.picks[1] !== null;
      return {
        ...state,
        picks: both
          ? state.picks
          : [seat === 0 ? state.picks[0] : null, seat === 1 ? state.picks[1] : null],
        youPicked: state.picks[seat] !== null,
      };
    }
    case 'TRIVIA':
      return {
        game: state.game,
        round: state.round,
        total: state.total,
        questionId: state.questions[state.round] ?? null,
        answers: state.answers.map((answer) => (answer === null ? null : 'ANSWERED')),
        scores: state.scores,
        lastOutcome: state.lastOutcome,
        youAnswered: state.answers[seat] !== null,
      };
    case 'MEMORY':
      return {
        game: state.game,
        rows: MEMORY_ROWS,
        cols: MEMORY_COLS,
        // 0-based pair ids only for cards the table may see.
        cards: state.deck.map((value, index) =>
          state.matched.includes(index) || state.revealed.includes(index) ? value : null,
        ),
        revealed: state.revealed,
        matched: state.matched,
        scores: state.scores,
        turn: state.turn,
      };
    default:
      return {};
  }
}
