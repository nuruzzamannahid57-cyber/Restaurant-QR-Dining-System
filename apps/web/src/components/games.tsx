'use client';

import { useState } from 'react';
import type { ReactNode } from 'react';
import { api, describeError } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import type { GameLobbyItem, GameRoomView } from '@/lib/types';

const REACTIONS = ['👏', '🔥', '😮', '😂', '🎉', '😭'] as const;

export function GamesLobby({
  games,
  enabled,
  onOpen,
  onJoin,
}: {
  games: readonly GameLobbyItem[];
  enabled: boolean;
  onOpen: (gameCode: string) => Promise<void>;
  onJoin: (code: string) => Promise<void>;
}): ReactNode {
  const { t, pick } = useI18n();
  const [joinCode, setJoinCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  if (!enabled) {
    return (
      <div className="card">
        <p>{t('games.title')}</p>
        <p className="badge badge--warn">{t('menu.unavailable')}</p>
      </div>
    );
  }

  return (
    <div className="stack">
      {error && (
        <div className="notice notice--warn" role="alert">
          <span className="error">{error}</span>
        </div>
      )}
      {games.map((game) => (
        <div className="card" key={game.code}>
          <div className="row row--between">
            <div>
              <h2 style={{ margin: 0 }}>{pick(game.name.en, game.name.bn)}</h2>
              <p className="small muted" style={{ margin: '0.2rem 0 0' }}>
                {game.players}/{game.maxPlayers}
              </p>
            </div>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy !== null}
              onClick={async () => {
                setBusy(game.code);
                setError(null);
                try {
                  await onOpen(game.code);
                } catch (caught) {
                  setError(describeError(caught).message);
                } finally {
                  setBusy(null);
                }
              }}
            >
              {busy === game.code ? t('common.loading') : t('games.create')}
            </button>
          </div>
        </div>
      ))}

      <div className="card">
        <h2>{t('games.join')}</h2>
        <div className="row">
          <label className="field" style={{ flex: 1, marginBottom: 0 }}>
            <span className="sr-only">{t('games.join')}</span>
            <input
              className="input"
              value={joinCode}
              onChange={(event) => setJoinCode(event.target.value.toUpperCase().slice(0, 6))}
              placeholder="ABCD23"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
            />
          </label>
          <button
            type="button"
            className="btn btn--secondary"
            disabled={joinCode.length !== 6 || busy !== null}
            onClick={async () => {
              setBusy('join');
              setError(null);
              try {
                await onJoin(joinCode);
              } catch (caught) {
                setError(describeError(caught).message);
              } finally {
                setBusy(null);
              }
            }}
          >
            {t('games.join')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The room view: board, turn indicator, reactions, and a rematch nudge. */
export function GameRoom({
  room,
  onMove,
  onReact,
}: {
  room: GameRoomView;
  onMove: (move: Record<string, unknown>) => Promise<void>;
  onReact: (reaction: string) => Promise<void>;
}): ReactNode {
  const { t, pick } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = room.state ?? {};
  const board = Array.isArray(state.board) ? (state.board as (number | null)[]) : null;
  const turn = typeof state.turn === 'number' ? state.turn : null;
  const yourTurn =
    room.yourSeat !== null && turn === room.yourSeat && room.status === 'IN_PROGRESS';

  const play = async (move: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await onMove(move);
    } catch (caught) {
      setError(describeError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="row row--between">
          <h2 style={{ margin: 0 }}>{pick(room.game.name.en, room.game.name.bn)}</h2>
          <span className="badge">{room.code}</span>
        </div>
        <p className="small muted">
          {room.players
            .map((player) => `T${player.tableNumber}${player.isYou ? ' (you)' : ''}`)
            .join(' vs ')}
        </p>

        {error && (
          <p className="error small" role="alert">
            {error}
          </p>
        )}

        {room.status === 'OPEN' && <p className="badge badge--warn">{t('games.waiting')}</p>}
        {room.status === 'IN_PROGRESS' && (
          <p className="badge">{yourTurn ? t('games.yourTurn') : t('games.theirTurn')}</p>
        )}
        {room.status === 'FINISHED' && (
          /* A win is a moment, not a badge: the word takes the display face at full
             size and a rule sweeps under it once. Losing is quieter — the same words,
             a settle instead of a sweep — because a guest who lost did not ask for a
             performance. Both are announced (`role="status"`), and both become still
             text under reduced motion. */
          <div
            className={`result ${
              room.players.find((p) => p.isYou && p.tableId === room.winnerTableId)
                ? 'result--won'
                : 'result--lost'
            }`}
            role="status"
          >
            <span className="result__word">
              {room.players.find((p) => p.isYou && p.tableId === room.winnerTableId)
                ? t('games.won')
                : t('games.lost')}
            </span>
            <span className="result__rule" aria-hidden="true" />
          </div>
        )}

        {board && (
          <div
            role="grid"
            aria-label={pick(room.game.name.en, room.game.name.bn)}
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: '0.4rem',
              marginTop: '0.75rem',
              maxWidth: 320,
            }}
          >
            {board.map((cell, index) => (
              <button
                key={index}
                type="button"
                role="gridcell"
                className="btn btn--secondary"
                style={{ minHeight: 88, fontSize: '2rem' }}
                disabled={!yourTurn || busy || cell !== null}
                aria-label={`cell ${index + 1}${cell ? `, player ${cell}` : ''}`}
                onClick={() => play({ cell: index })}
              >
                {cell === 1 ? '✕' : cell === 2 ? '◯' : ''}
              </button>
            ))}
          </div>
        )}

        {room.question && (
          <div style={{ marginTop: '0.75rem' }}>
            <h3>{pick(room.question.promptEn, room.question.promptBn)}</h3>
            <div className="grid">
              {room.question.options.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  className="btn btn--secondary btn--block"
                  disabled={!yourTurn || busy}
                  onClick={() => play({ answer: option.key })}
                >
                  {pick(option.textEn, option.textBn)}
                </button>
              ))}
            </div>
          </div>
        )}

        {!board && !room.question && room.status === 'IN_PROGRESS' && (
          <div className="row row--wrap" style={{ marginTop: '0.75rem' }}>
            {['ROCK', 'PAPER', 'SCISSORS'].map((pickLabel) => (
              <button
                key={pickLabel}
                type="button"
                className="btn btn--secondary"
                disabled={!yourTurn || busy}
                onClick={() => play({ pick: pickLabel })}
              >
                {pickLabel}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <h3>{t('games.title')}</h3>
        <div className="row row--wrap">
          {REACTIONS.map((reaction) => (
            <button
              key={reaction}
              type="button"
              className="chip"
              aria-label={reaction}
              onClick={() => void onReact(reaction)}
            >
              {reaction}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Rooms are created server-side; this helper keeps the two call sites small. */
export async function openRoom(
  gameCode: string,
  sessionToken: string | null,
): Promise<GameRoomView> {
  return api<GameRoomView>('/games/rooms', { method: 'POST', body: { gameCode }, sessionToken });
}
