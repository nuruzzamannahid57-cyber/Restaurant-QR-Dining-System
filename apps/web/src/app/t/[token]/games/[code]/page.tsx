'use client';

import { useParams } from 'next/navigation';
import { useCallback } from 'react';
import type { ReactNode } from 'react';
import { GuestFrame } from '@/components/guest-frame';
import { GameRoom } from '@/components/games';
import { api } from '@/lib/api';
import { useGuest } from '@/lib/guest';
import { usePolledResource } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import type { GameRoomView } from '@/lib/types';

export default function GameRoomPage(): ReactNode {
  const { code } = useParams<{ token: string; code: string }>();
  const { t } = useI18n();
  const { sessionToken } = useGuest();

  const room = usePolledResource<GameRoomView>(
    useCallback(
      () => api(`/games/rooms/${encodeURIComponent(code)}`, { sessionToken }),
      [code, sessionToken],
    ),
    // A turn-based game does not need a socket to feel live: two seconds is under
    // the threshold where a player wonders whether their move registered.
    { intervalMs: 2000 },
  );

  return (
    <GuestFrame title={t('games.title')} requireSession={Boolean(sessionToken)}>
      {room.error && <p className="error">{room.error.message}</p>}
      {room.data && (
        <GameRoom
          room={room.data}
          onMove={async (move) => {
            await api('/games/moves', { method: 'POST', body: { code, move }, sessionToken });
            await room.reload();
          }}
          onReact={async (reaction) => {
            await api(`/games/rooms/${encodeURIComponent(code)}/reactions`, {
              method: 'POST',
              body: { reaction },
              sessionToken,
            });
          }}
        />
      )}
    </GuestFrame>
  );
}
