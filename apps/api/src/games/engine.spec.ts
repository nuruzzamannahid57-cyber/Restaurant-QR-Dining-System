import {
  applyMove,
  initialState,
  IllegalMove,
  publicState,
  type MemoryState,
  type RpsState,
  type TicTacToeState,
  type TriviaState,
} from './engine';
import { TRIVIA_ANSWER_KEY } from './questions';

const QUESTIONS = TRIVIA_ANSWER_KEY.slice(0, 5);

describe('game engine: tic-tac-toe', () => {
  const start = initialState('TICTACTOE', QUESTIONS) as TicTacToeState;

  it('rejects a move out of turn without changing the board', () => {
    expect(() => applyMove(start, 1, { cell: 0 })).toThrow(IllegalMove);
    expect((start as TicTacToeState).board).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('rejects an occupied cell and an out-of-range cell', () => {
    const move = applyMove(start, 0, { cell: 4 });
    expect(() => applyMove(move.state, 1, { cell: 4 })).toThrow(/taken/);
    expect((move.state as TicTacToeState).board[4]).toBe(1);
    expect(() => applyMove(move.state, 0, { cell: 9 })).toThrow(IllegalMove);
    expect(() => applyMove(move.state, 0, { cell: '4' })).toThrow(IllegalMove);
  });

  it('declares a winner when a row is completed', () => {
    let state = start;
    const sequence: [number, number][] = [
      [0, 0],
      [1, 3],
      [0, 1],
      [1, 4],
      [0, 2],
    ];
    let finished = false;
    for (const [seat, cell] of sequence) {
      const result = applyMove(state, seat, { cell });
      state = result.state as TicTacToeState;
      finished = result.finished;
    }
    expect(finished).toBe(true);
  });
});

describe('game engine: rock-paper-scissors', () => {
  it('keeps the first pick hidden from the opponent', () => {
    const start = initialState('RPS', QUESTIONS) as RpsState;
    const after = applyMove(start, 0, { choice: 'ROCK' });
    const viewForOpponent = publicState(after.state, 1) as { picks: unknown[] };
    expect(viewForOpponent.picks[0]).toBeNull();
    expect(publicState(after.state, 0)).toMatchObject({ youPicked: true });
  });

  it('scores a round and ends at two wins', () => {
    let state = initialState('RPS', QUESTIONS) as RpsState;
    const play = (seat: number, choice: 'ROCK' | 'PAPER' | 'SCISSORS') => {
      const result = applyMove(state, seat, { choice });
      state = result.state as RpsState;
      return result;
    };
    play(0, 'ROCK');
    let result = play(1, 'SCISSORS'); // seat 0 wins round 1
    expect(state.wins).toEqual([1, 0]);
    expect(result.finished).toBe(false);

    play(0, 'PAPER');
    result = play(1, 'SCISSORS'); // seat 1 wins round 2
    expect(state.wins).toEqual([1, 1]);

    play(0, 'ROCK');
    result = play(1, 'PAPER'); // seat 1 wins the match 2–1
    expect(result.finished).toBe(true);
    expect(result.winner).toBe(1);
  });

  it('refuses a second pick in the same round', () => {
    const start = initialState('RPS', QUESTIONS) as RpsState;
    const after = applyMove(start, 0, { choice: 'ROCK' });
    expect(() => applyMove(after.state, 0, { choice: 'PAPER' })).toThrow(/already picked/);
  });

  it('rejects anything that is not one of the three choices', () => {
    const start = initialState('RPS', QUESTIONS) as RpsState;
    expect(() => applyMove(start, 0, { choice: 'LIZARD' })).toThrow(IllegalMove);
    expect(() => applyMove(start, 0, {})).toThrow(IllegalMove);
  });
});

describe('game engine: trivia', () => {
  it('never exposes the answer key to a player', () => {
    const state = initialState('TRIVIA', TRIVIA_ANSWER_KEY) as TriviaState;
    const view = publicState(state, 0);
    expect(view).not.toHaveProperty('correctIndex');
    expect(view).not.toHaveProperty('questions');
    expect(view).toMatchObject({ round: 0, total: 5, youAnswered: false });
  });

  it('hides the other seat’s answer until both have answered', () => {
    const state = initialState('TRIVIA', TRIVIA_ANSWER_KEY) as TriviaState;
    const after = applyMove(state, 0, { answer: state.correctIndex });
    expect((publicState(after.state, 0) as { answers: unknown[] }).answers[1]).toBeNull();
    expect((publicState(after.state, 0) as { answers: unknown[] }).answers[0]).toBe('ANSWERED');
  });

  it('awards points for correct answers and finishes after five rounds', () => {
    let state = initialState('TRIVIA', TRIVIA_ANSWER_KEY) as TriviaState;
    for (let round = 0; round < 5; round += 1) {
      const correct = state.correctIndex;
      const wrong = (correct + 1) % 4;
      const first = applyMove(state, 0, { answer: correct });
      const result = applyMove(first.state, 1, { answer: wrong });
      state = result.state as TriviaState;
      if (round === 4) {
        expect(result.finished).toBe(true);
        expect(result.winner).toBe(0);
      }
    }
    expect(state.scores).toEqual([5, 0]);
  });
});

describe('game engine: memory match', () => {
  const deck = [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7];
  const base: MemoryState = {
    game: 'MEMORY',
    deck,
    revealed: [],
    matched: [],
    scores: [0, 0],
    turn: 0,
  };

  it('hides every face until it is flipped', () => {
    const view = publicState(base, 0) as { cards: (number | null)[] };
    expect(view.cards.every((card) => card === null)).toBe(true);
  });

  it('keeps the turn on a match and scores it', () => {
    const first = applyMove(base, 0, { card: 0 });
    const second = applyMove(first.state, 0, { card: 1 });
    expect(second.state).toMatchObject({ scores: [1, 0], turn: 0, matched: [0, 1] });
    expect((second.state as MemoryState).revealed).toEqual([]);
  });

  it('passes the turn on a mismatch, and the next flip clears the board', () => {
    const first = applyMove(base, 0, { card: 0 });
    const mismatch = applyMove(first.state, 0, { card: 2 });
    expect(mismatch.state).toMatchObject({ turn: 1 });
    expect((mismatch.state as MemoryState).revealed).toEqual([0, 2]);

    // Seat 0 cannot keep flipping: it is seat 1's move.
    expect(() => applyMove(mismatch.state, 0, { card: 4 })).toThrow(/other table/);
    const next = applyMove(mismatch.state, 1, { card: 4 });
    expect((next.state as MemoryState).revealed).toEqual([4]);
  });

  it('ignores a card that is already matched', () => {
    const matched: MemoryState = { ...base, matched: [0, 1] };
    expect(() => applyMove(matched, 0, { card: 0 })).toThrow(/already matched/);
  });
});

describe('game engine: determinism and validation', () => {
  it('builds the same trivia round from the same seed', () => {
    const seeded = () => 0.123456;
    const left = initialState('TRIVIA', TRIVIA_ANSWER_KEY, seeded) as TriviaState;
    const right = initialState('TRIVIA', TRIVIA_ANSWER_KEY, seeded) as TriviaState;
    expect(left.questions).toEqual(right.questions);
  });

  it('rejects a malformed move payload rather than guessing', () => {
    const state = initialState('TICTACTOE', QUESTIONS);
    expect(() => applyMove(state, 0, null)).toThrow(IllegalMove);
    expect(() => applyMove(state, 0, [0])).toThrow(IllegalMove);
  });
});
