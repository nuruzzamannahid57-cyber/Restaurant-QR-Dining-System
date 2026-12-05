'use client';

import { useParams, useRouter } from 'next/navigation';
import { useCallback } from 'react';
import type { ReactNode } from 'react';
import { GuestFrame } from '@/components/guest-frame';
import { GamesLobby, openRoom } from '@/components/games';
import { api } from '@/lib/api';
import { useGuest } from '@/lib/guest';
import { usePolledResource } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import type { GameLobbyItem, GameRoomView } from '@/lib/types';

export default function GamesPage(): ReactNode {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const { t } = useI18n();
  const { sessionToken } = useGuest();

  const lobby = usePolledResource<{ enabled: boolean; data: GameLobbyItem[] }>(
    useCallback(() => api('/games', {}), []),
    { intervalMs: 20_000 },
  );

  return (
    <GuestFrame title={t('games.title')} requireSession={Boolean(sessionToken)}>
      {lobby.error && <p className="error">{lobby.error.message}</p>}
      {lobby.data && (
        <GamesLobby
          enabled={lobby.data.enabled}
          games={lobby.data.data}
          onOpen={async (gameCode) => {
            const room = await openRoom(gameCode, sessionToken);
            router.push(`/t/${token}/games/${room.code}`);
          }}
          onJoin={async (code) => {
            const room = await api<GameRoomView>(`/games/rooms/${code}/join`, {
              method: 'POST',
              sessionToken,
            });
            router.push(`/t/${token}/games/${room.code}`);
          }}
        />
      )}
    </GuestFrame>
  );
}
