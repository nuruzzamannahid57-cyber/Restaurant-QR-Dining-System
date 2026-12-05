import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/lib/i18n';
import type { MenuCategory, MenuItem } from '@/lib/types';
import { MenuBrowser } from './menu';

const dish = (overrides: Partial<MenuItem> = {}): MenuItem => ({
  id: '11111111-1111-4111-8111-111111111111',
  categoryId: '22222222-2222-4222-8222-222222222222',
  nameEn: 'Kacchi Biryani',
  nameBn: 'কাচ্চি বিরিয়ানি',
  descriptionEn: 'Slow-cooked mutton and rice',
  descriptionBn: 'ধীরে রান্না করা মাটন ও ভাত',
  price: '250.00',
  imageUrl: null,
  prepTimeMinutes: 25,
  station: 'MAIN',
  isVeg: false,
  isAvailable: true,
  availableNow: true,
  avgRating: '4.50',
  reviewCount: 12,
  spicyOptions: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      nameEn: 'Mild',
      nameBn: 'কম ঝাল',
      isDefault: true,
    },
    { id: '44444444-4444-4444-8444-444444444444', nameEn: 'Hot', nameBn: 'ঝাল', isDefault: false },
  ],
  addOns: [
    {
      id: '55555555-5555-4555-8555-555555555555',
      nameEn: 'Borhani',
      nameBn: 'বোরহানি',
      price: '40.00',
    },
  ],
  ...overrides,
});

const category = (items: MenuItem[]): MenuCategory => ({
  id: '22222222-2222-4222-8222-222222222222',
  nameEn: 'Mains',
  nameBn: 'প্রধান',
  descriptionEn: null,
  descriptionBn: null,
  imageUrl: null,
  items,
});

const renderMenu = (items: MenuItem[], onAdd = vi.fn(), locale: 'en' | 'bn' = 'en') =>
  render(
    <I18nProvider initialLocale={locale}>
      <MenuBrowser categories={[category(items)]} onAdd={onAdd} />
    </I18nProvider>,
  );

describe('<MenuBrowser />', () => {
  it('renders the dish bilingually and adds it with its spice level', async () => {
    const onAdd = vi.fn();
    renderMenu([dish()], onAdd);

    expect(screen.getByRole('heading', { name: 'Kacchi Biryani' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /add: kacchi biryani/i }));
    // The dialog is native; picking "Hot" is what a guest would tap next.
    await userEvent.click(screen.getByRole('button', { name: 'Hot' }));
    await userEvent.click(screen.getByRole('checkbox', { name: /borhani/i }));
    await userEvent.click(screen.getByRole('button', { name: /^add$/i }));

    expect(onAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        menuItemId: dish().id,
        quantity: 1,
        spicyOptionId: '44444444-4444-4444-8444-444444444444',
        addOnIds: ['55555555-5555-4555-8555-555555555555'],
      }),
    );
  });

  it('shows an unavailable dish but refuses to add it', () => {
    renderMenu([dish({ availableNow: false })]);
    expect(screen.getByText(/unavailable now/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /add: kacchi biryani/i })).toBeDisabled();
  });

  it('filters by search text and by Bangla name', async () => {
    renderMenu([
      dish(),
      dish({
        id: '99999999-9999-4999-8999-999999999999',
        nameEn: 'Beef Tehari',
        nameBn: 'গরুর তেহারি',
      }),
    ]);

    await userEvent.type(screen.getByRole('searchbox'), 'tehari');
    expect(screen.getByRole('heading', { name: 'Beef Tehari' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Kacchi Biryani' })).not.toBeInTheDocument();
  });

  it('renders the Bangla name when the locale is Bangla', () => {
    renderMenu([dish()], vi.fn(), 'bn');
    expect(screen.getByRole('heading', { name: 'কাচ্চি বিরিয়ানি' })).toBeInTheDocument();
    expect(screen.getByRole('searchbox')).toHaveAttribute('placeholder', 'খাবার খুঁজুন');
  });
});
