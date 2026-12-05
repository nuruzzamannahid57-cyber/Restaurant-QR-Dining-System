'use client';

import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import type { Order } from '@/lib/types';
import { useI18n } from '@/lib/i18n';
import { Icon } from './icons';
import { MotionScene } from './motion-scene';

/**
 * The cooking scene.
 *
 * Four layers — pan, steam, plate, table — cross-fade as the *server's* order status
 * moves. Nothing here invents progress: the layer shown is the status the API last
 * returned, so a slow kitchen looks slow and an idle one does not animate.
 *
 * The illustration is inline SVG (no image request, no layout shift), and the stage
 * name is always in text underneath: the scene is `aria-hidden`, the sentence is not.
 */
const STAGE_FOR_STATUS: Record<Order['status'], number> = {
  PLACED: 0,
  ACCEPTED: 0,
  COOKING: 1,
  READY: 2,
  SERVED: 2,
  CANCELLED: 0,
};

export function CookingScene({ status }: { status: Order['status'] }): ReactNode {
  const { t } = useI18n();
  const stage = STAGE_FOR_STATUS[status] ?? 0;
  const served = status === 'READY' || status === 'SERVED';
  const cooking = status === 'COOKING';

  return (
    <div className="scene" data-stage={stage} aria-hidden="true">
      {stage === 1 && (
        <>
          <span className="scene__steam" style={{ left: '42%' }} />
          <span className="scene__steam" style={{ left: '50%' }} />
          <span className="scene__steam" style={{ left: '58%' }} />
        </>
      )}
      <div className="scene__layer" data-active={stage === 0}>
        <PanGlyph />
      </div>
      <div className="scene__layer" data-active={stage === 1}>
        {/* While the pan is on the fire, the animated scene plays; if the runtime or the
            JSON cannot load, the same pan is drawn by hand underneath. */}
        {cooking ? (
          <MotionScene
            src="/motion/cooking.json"
            label={t('orders.status.COOKING')}
            fallback={<PanGlyph steam />}
            className="scene__motion"
          />
        ) : (
          <PanGlyph steam />
        )}
      </div>
      <div
        className="scene__layer"
        data-active={stage === 2}
        style={
          served
            ? { transform: 'scale(1)', transition: 'transform var(--dur-slow) var(--ease-spring)' }
            : undefined
        }
      >
        <PlateGlyph />
      </div>
    </div>
  );
}

function PanGlyph({ steam = false }: { steam?: boolean }) {
  return (
    <svg viewBox="0 0 240 80" width="62%" height="70%" role="presentation">
      <ellipse cx="120" cy="58" rx="62" ry="10" fill="var(--line)" opacity="0.55" />
      <rect
        x="62"
        y="40"
        width="116"
        height="16"
        rx="8"
        fill="var(--surface)"
        stroke="var(--ink)"
        strokeWidth="2"
      />
      <rect x="176" y="44" width="40" height="6" rx="3" fill="var(--ink)" />
      <ellipse
        cx="120"
        cy="40"
        rx="56"
        ry="7"
        fill="var(--paper-deep)"
        stroke="var(--ink)"
        strokeWidth="2"
      />
      {steam && (
        <>
          <path
            d="M104 30c4-8-2-12 2-20"
            stroke="var(--ink-muted)"
            strokeWidth="2"
            fill="none"
            opacity="0.5"
          />
          <path
            d="M124 28c4-8-2-12 2-20"
            stroke="var(--ink-muted)"
            strokeWidth="2"
            fill="none"
            opacity="0.5"
          />
        </>
      )}
    </svg>
  );
}

function PlateGlyph() {
  return (
    <svg viewBox="0 0 240 80" width="62%" height="70%" role="presentation">
      <ellipse cx="120" cy="58" rx="70" ry="10" fill="var(--line)" opacity="0.55" />
      <circle cx="120" cy="44" r="26" fill="var(--surface)" stroke="var(--ink)" strokeWidth="2" />
      <circle cx="120" cy="44" r="16" fill="var(--saffron)" opacity="0.35" />
      <circle cx="120" cy="44" r="9" fill="var(--ember)" opacity="0.55" />
    </svg>
  );
}

/**
 * The ETA ring. The value comes from `estimatedReadyAt`; the ring eases to it for the
 * same reason the scene cross-fades — to show a change, not to fill time.
 */
export function EtaRing({
  minutesLeft,
  totalMinutes,
  done = false,
}: {
  minutesLeft: number | null;
  totalMinutes: number;
  done?: boolean;
}): ReactNode {
  const { t } = useI18n();
  const radius = 30;
  const circumference = 2 * Math.PI * radius;
  const fraction =
    done || minutesLeft === null
      ? done
        ? 1
        : 0
      : Math.max(0.04, Math.min(1, 1 - minutesLeft / Math.max(1, totalMinutes)));

  return (
    <div className="eta" role="group" aria-label={t('orders.readyIn')}>
      <svg className="eta__ring" width="76" height="76" viewBox="0 0 76 76" aria-hidden="true">
        <circle className="eta__track" cx="38" cy="38" r={radius} />
        <circle
          className="eta__value"
          cx="38"
          cy="38"
          r={radius}
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - fraction)}
          style={done ? { stroke: 'var(--moss)' } : undefined}
        />
      </svg>
      <div>
        <div className="eta__number" aria-hidden="true">
          {done ? '✓' : minutesLeft === null ? '—' : minutesLeft}
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          {done
            ? t('orders.status.SERVED')
            : `${t('orders.readyIn')} ${minutesLeft ?? '—'} ${t('menu.minutes')}`}
        </p>
      </div>
    </div>
  );
}

/**
 * Press-and-hold, because calling a waiter is an interruption of someone's work.
 *
 * 600 ms of intent, a radial fill that shows the press is registering, a haptic tick
 * at the start and at the commit, and no way to spam it: while the request is in
 * flight or a call is already open, the control is disabled and says why in words.
 *
 * A tap that ends early cancels — a pocket tap must not call anyone. Keyboard users
 * press Space/Enter and the keyup commits, which is the same rule without a pointer.
 */
export function HoldButton({
  label,
  waitingLabel,
  blockedLabel,
  onCommit,
  disabled = false,
  holdMs = 600,
}: {
  label: string;
  waitingLabel: string;
  blockedLabel?: string;
  onCommit: () => void;
  disabled?: boolean;
  holdMs?: number;
}): ReactNode {
  const [progress, setProgress] = useState(0);
  const [state, setState] = useState<'idle' | 'holding' | 'sent' | 'blocked'>(
    disabled ? 'blocked' : 'idle',
  );
  const frame = useRef<number | null>(null);
  const startedAt = useRef<number>(0);

  useEffect(() => {
    setState(disabled ? 'blocked' : 'idle');
  }, [disabled]);

  useEffect(() => {
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, []);

  const stop = (commit: boolean) => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    const elapsed = Date.now() - startedAt.current;
    if (commit && elapsed >= holdMs) {
      setProgress(1);
      setState('sent');
      onCommit();
    } else {
      setProgress(0);
      setState(disabled ? 'blocked' : 'idle');
    }
  };

  const start = () => {
    if (disabled) return;
    setState('holding');
    startedAt.current = Date.now();
    const tick = () => {
      const elapsed = Date.now() - startedAt.current;
      const next = Math.min(1, elapsed / holdMs);
      setProgress(next);
      if (next < 1) frame.current = requestAnimationFrame(tick);
      else {
        frame.current = null;
        setState('sent');
        onCommit();
      }
    };
    frame.current = requestAnimationFrame(tick);
  };

  const labelText =
    state === 'sent' ? waitingLabel : state === 'blocked' && blockedLabel ? blockedLabel : label;

  return (
    <button
      type="button"
      className="hold"
      data-state={state}
      style={{ ['--hold-progress' as string]: progress }}
      disabled={state === 'blocked' || state === 'sent'}
      aria-label={labelText}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture?.(event.pointerId);
        start();
      }}
      onPointerUp={() => stop(state === 'holding')}
      onPointerLeave={() => state === 'holding' && stop(false)}
      onPointerCancel={() => stop(false)}
      onKeyDown={(event) => {
        if ((event.key === ' ' || event.key === 'Enter') && state === 'idle') {
          event.preventDefault();
          start();
        }
      }}
      onKeyUp={(event) => {
        if (event.key === ' ' || event.key === 'Enter') stop(state === 'holding');
      }}
    >
      <span className="hold__fill" aria-hidden="true" />
      {state === 'sent' && (
        <MotionScene
          src="/motion/waiter-call.json"
          label={waitingLabel}
          fallback={null}
          className="hold__motion"
        />
      )}
      <span className="hold__label">
        <Icon name={state === 'sent' ? 'check' : 'bell'} />
        {labelText}
      </span>
    </button>
  );
}
