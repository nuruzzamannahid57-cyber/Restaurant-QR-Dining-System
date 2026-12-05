'use client';

import type { ReactNode } from 'react';
import { useState } from 'react';
import { Icon, type IconName } from '@/components/icons';
import { DishMedia } from '@/components/dish-media';
import { MotionScene } from '@/components/motion-scene';
import { HoldButton } from '@/components/tracker';
import { I18nProvider } from '@/lib/i18n';
import { haptic } from '@/lib/motion';

const ICONS: IconName[] = [
  'flame',
  'cart',
  'bell',
  'clock',
  'receipt',
  'table',
  'star',
  'check',
  'arrow-right',
  'chevron-right',
  'wifi',
  'play',
  'trophy',
  'split',
  'waiter',
  'close',
];

/** Every state, side by side, in both languages. Nothing here is a screenshot. */
export function Gallery(): ReactNode {
  const [locale, setLocale] = useState<'en' | 'bn'>('en');
  const [motion, setMotion] = useState<'full' | 'reduced'>('full');
  const [spice, setSpice] = useState(1);

  const applyMotion = (value: 'full' | 'reduced') => {
    setMotion(value);
    document.documentElement.dataset.motion = value;
  };

  return (
    <I18nProvider key={locale} initialLocale={locale}>
      <main className="shell shell--wide" id="main" style={{ paddingTop: 'var(--sp-5)' }}>
        <header className="menu-hero">
          <p className="label">Gallery · both languages · both motion modes</p>
          <h1 className="menu-hero__line">BhojonDine, in pieces</h1>
          <div className="row row--wrap">
            <button className="chip" aria-pressed={locale === 'en'} onClick={() => setLocale('en')}>
              English
            </button>
            <button className="chip" aria-pressed={locale === 'bn'} onClick={() => setLocale('bn')}>
              বাংলা
            </button>
            <button
              className="chip"
              aria-pressed={motion === 'full'}
              onClick={() => applyMotion('full')}
            >
              Full motion
            </button>
            <button
              className="chip"
              aria-pressed={motion === 'reduced'}
              onClick={() => applyMotion('reduced')}
            >
              Reduced motion
            </button>
          </div>
        </header>

        <div className="rule">
          <h2 className="rule__label" style={{ margin: 0 }}>
            Type
          </h2>
        </div>
        <p className="display">১ · ২ · ৩</p>
        <h1>Kacchi, cooked overnight</h1>
        <h2>গরম ভাত, ঠান্ডা বোরহানি</h2>
        <p>
          Body copy at 16 px, Public Sans then Hind Siliguri.{' '}
          <span className="muted">Muted secondary text sits at 5.23:1 on paper.</span>
        </p>
        <p className="label">Micro label · 12 px · tracked</p>

        <div className="rule">
          <h2 className="rule__label" style={{ margin: 0 }}>
            Controls
          </h2>
        </div>
        <div className="row row--wrap">
          <button className="btn btn--primary">Add to order</button>
          <button className="btn btn--secondary">Cancel</button>
          <button className="btn btn--ghost">Skip</button>
          <button className="btn btn--danger">Remove</button>
          <button className="btn btn--primary" disabled>
            Unavailable
          </button>
        </div>
        <div className="row row--wrap">
          <button className="chip" aria-pressed={true}>
            Mains
          </button>
          <button className="chip" aria-pressed={false}>
            Drinks
          </button>
        </div>
        <div className="row row--wrap">
          <span className="badge">Placed</span>
          <span className="badge badge--ok">Ready</span>
          <span className="badge badge--warn">Unavailable now</span>
          <span className="badge badge--danger">Cancelled</span>
        </div>
        <div className="row row--wrap">
          <span className="stamp">
            Table <span className="stamp__table">07</span>
          </span>
          <span className="verified">
            <Icon name="check" size={14} /> Verified
          </span>
        </div>

        <div className="rule">
          <h2 className="rule__label" style={{ margin: 0 }}>
            The spice ladder
          </h2>
        </div>
        <div className="spice">
          <div className="spice__track">
            {['Mild', 'Medium', 'Hot', 'Extra hot'].map((level, index) => (
              <button
                key={level}
                className="spice__step"
                aria-pressed={spice === index}
                onClick={() => {
                  haptic('tap');
                  setSpice(index);
                }}
              >
                <span style={{ display: 'flex', gap: 1 }} aria-hidden="true">
                  {Array.from({ length: index + 1 }, (_, flame) => (
                    <Icon key={flame} name="flame" size={14} className="spice__flame" />
                  ))}
                </span>
                {level}
              </button>
            ))}
          </div>
        </div>

        <div className="rule">
          <h2 className="rule__label" style={{ margin: 0 }}>
            States
          </h2>
        </div>
        <div className="grid grid--two">
          <div className="card">
            <p className="label">Empty</p>
            <p className="small muted" style={{ margin: 0 }}>
              Nothing ordered yet. The menu is one tap away.
            </p>
          </div>
          <div className="card">
            <p className="label">Loading</p>
            <div className="row">
              <span className="pending-dot" aria-hidden="true" />
              <span className="small muted">Checking with the kitchen…</span>
            </div>
          </div>
          <div className="notice notice--warn">
            <p className="small" style={{ margin: 0 }}>
              <strong>Offline.</strong> Your order is saved and will send when the signal returns.
            </p>
          </div>
          <div className="card">
            <p className="label">Error</p>
            <p className="error small" style={{ margin: 0 }}>
              The kitchen did not answer. Try again.
            </p>
          </div>
        </div>

        <div className="rule">
          <h2 className="rule__label" style={{ margin: 0 }}>
            Receipt and totals
          </h2>
        </div>
        <div className="receipt">
          <div className="receipt__row">
            <span>2 × Kacchi Biryani</span>
            <span>৳ 840</span>
          </div>
          <div className="receipt__row">
            <span>1 × Borhani</span>
            <span>৳ 60</span>
          </div>
          <div className="receipt__row receipt__row--total">
            <span>Total</span>
            <span>৳ 900</span>
          </div>
        </div>

        <div className="rule">
          <h2 className="rule__label" style={{ margin: 0 }}>
            Icons
          </h2>
        </div>
        <div className="row row--wrap" style={{ gap: 'var(--sp-4)' }}>
          {ICONS.map((name) => (
            <span key={name} className="row" style={{ gap: 'var(--sp-1)' }}>
              <Icon name={name} size={24} />
              <span className="small muted">{name}</span>
            </span>
          ))}
        </div>

        <div className="rule">
          <h2 className="rule__label" style={{ margin: 0 }}>
            Photography
          </h2>
        </div>
        <div className="grid grid--two">
          <div>
            <p className="label">No photo (placeholder)</p>
            <DishMedia src={null} alt="Kacchi biryani" initial="K" sizes="240px" />
          </div>
          <div>
            <p className="label">Focal: top</p>
            <DishMedia
              src="/api/media/00000000-0000-4000-8000-000000000000"
              alt="Borhani"
              focal="top"
              initial="B"
              sizes="240px"
            />
          </div>
        </div>

        <div className="rule">
          <h2 className="rule__label" style={{ margin: 0 }}>
            Animated scene (falls back to the drawing)
          </h2>
        </div>
        <div className="scene" style={{ maxWidth: 320 }}>
          <MotionScene
            src="/motion/cooking.json"
            label="Cooking"
            fallback={<p className="small muted">Static fallback: the pan, drawn by hand.</p>}
          />
        </div>

        <div className="rule">
          <h2 className="rule__label" style={{ margin: 0 }}>
            Win / lose
          </h2>
        </div>
        <div className="grid grid--two">
          <div className="result result--won">
            <span className="result__word">You won</span>
            <span className="result__rule" aria-hidden="true" />
          </div>
          <div className="result result--lost">
            <span className="result__word">Next time</span>
            <span className="result__rule" aria-hidden="true" />
          </div>
        </div>

        <div className="rule">
          <h2 className="rule__label" style={{ margin: 0 }}>
            Press and hold
          </h2>
        </div>
        <HoldButton
          label="Hold to call a waiter"
          waitingLabel="A waiter is on the way"
          onCommit={() => haptic('commit')}
        />
      </main>
    </I18nProvider>
  );
}
