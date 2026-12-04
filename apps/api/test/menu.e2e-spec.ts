import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AuditService } from '../src/audit/audit.service';
import { minutesSinceLocalMidnight, VENUE_UTC_OFFSET_MINUTES } from '../src/menu/availability';
import { generateTableToken } from '../src/floor/tokens';
import { TableRow } from '../src/database/step4.types';
import {
  createStaff,
  createTestApp,
  login,
  Session,
  StaffFixture,
  stepUp,
  TestContext,
} from './support/test-app';

/** Menu composition, admin writes, price auditing and schedule-based availability. */
describe('menu: categories, dishes, add-ons and availability', () => {
  let ctx: TestContext;
  let adminUser: StaffFixture;
  let admin: Session;
  let adminStepUp: string;
  let waiter: Session;

  beforeAll(async () => {
    ctx = await createTestApp();
    adminUser = await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled' });
    admin = await login(ctx, adminUser);
    adminStepUp = await stepUp(ctx, adminUser, admin, 'MENU_WRITE');
    const waiterUser = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    waiter = await login(ctx, waiterUser, { stepOffset: 1 });
  });

  afterAll(async () => {
    await ctx?.close();
  });

  function asAdmin(method: 'post' | 'patch', path: string) {
    return request(ctx.server)
      [method](path)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Step-Up-Token', adminStepUp);
  }

  /** A table whose token the guest tests can use. */
  async function makeTable(number: number): Promise<TableRow> {
    const now = new Date();
    return ctx.db.tables.create({
      number,
      label: null,
      token: generateTableToken(),
      tokenIssuedAt: now,
      tokenRevokedAt: null,
      activationFailCount: 0,
      activationLockedUntil: null,
      status: 'FREE',
      isActive: true,
    });
  }

  async function category(name: string) {
    const response = await asAdmin('post', '/admin/menu/categories')
      .send({ nameEn: name, nameBn: `${name} বাংলা`, sortOrder: 1 })
      .expect(201);
    return response.body.id as string;
  }

  it('MEN-01 creates categories, dishes, spice levels and add-ons, then serves them', async () => {
    const categoryId = await category('Rice');
    const addOn = await asAdmin('post', '/admin/menu/add-ons')
      .send({ nameEn: 'Extra salad', nameBn: 'সালাদ', price: '40.00' })
      .expect(201);

    const item = await asAdmin('post', '/admin/menu/items')
      .send({
        categoryId,
        nameEn: 'Chicken biryani',
        nameBn: 'চিকেন বিরিয়ানি',
        price: '320.00',
        prepTimeMinutes: 25,
        station: 'MAIN',
        isVeg: false,
        spicyOptions: [
          { nameEn: 'Mild', nameBn: 'কম ঝাল', isDefault: true },
          { nameEn: 'Hot', nameBn: 'ঝাল' },
        ],
      })
      .expect(201);

    await asAdmin('post', `/admin/menu/items/${item.body.id}/add-ons`)
      .send({ addOnId: addOn.body.id })
      .expect(201);

    const table = await makeTable(101);
    const menu = await request(ctx.server).get(`/t/${table.token}/menu`).expect(200);

    const dishes = menu.body.data.flatMap((row: { items: unknown[] }) => row.items) as {
      id: string;
      price: string;
      isVeg: boolean;
      availableNow: boolean;
      spicyOptions: { nameEn: string; isDefault: boolean }[];
      addOns: { price: string }[];
    }[];
    const dish = dishes.find((row) => row.id === item.body.id);
    expect(dish).toBeDefined();
    expect(dish?.price).toBe('320.00');
    expect(dish?.isVeg).toBe(false);
    expect(dish?.availableNow).toBe(true);
    expect(dish?.spicyOptions.map((option) => option.nameEn)).toEqual(['Mild', 'Hot']);
    expect(dish?.addOns[0]?.price).toBe('40.00');
  });

  it('MEN-02 hides inactive dishes and honours the serving window', async () => {
    const categoryId = await category('Breakfast');
    const hidden = await asAdmin('post', '/admin/menu/items')
      .send({ categoryId, nameEn: 'Hidden', nameBn: 'লুকানো', price: '100.00' })
      .expect(201);
    await asAdmin('patch', `/admin/menu/items/${hidden.body.id}`)
      .send({ isActive: false })
      .expect(200);

    // A window that opens two hours from "now" in the venue's local time, so it
    // cannot be open at the instant the test runs.
    const clock = (offsetMinutes: number): string => {
      const minutes =
        (minutesSinceLocalMidnight(new Date(), VENUE_UTC_OFFSET_MINUTES) + offsetMinutes + 1440) %
        1440;
      return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    };
    const from = clock(120);
    const to = clock(240);

    const scheduled = await asAdmin('post', '/admin/menu/items')
      .send({
        categoryId,
        nameEn: 'Khichuri',
        nameBn: 'খিচুড়ি',
        price: '180.00',
        availableFrom: from,
        availableTo: to,
      })
      .expect(201);

    const table = await makeTable(102);
    const menu = await request(ctx.server).get(`/t/${table.token}/menu`).expect(200);
    const dishes = menu.body.data.flatMap(
      (row: { items: { id: string; availableNow: boolean }[] }) => row.items,
    );

    expect(dishes.some((dish: { id: string }) => dish.id === hidden.body.id)).toBe(false);
    const khichuri = dishes.find((dish: { id: string }) => dish.id === scheduled.body.id);
    expect(khichuri?.availableNow).toBe(false);

    await request(ctx.server).get(`/t/${table.token}/menu/items/${hidden.body.id}`).expect(404);
  });

  it('MEN-03 a price change is audited with before and after', async () => {
    const categoryId = await category('Grill');
    const item = await asAdmin('post', '/admin/menu/items')
      .send({ categoryId, nameEn: 'Kebab', nameBn: 'কাবাব', price: '300.00', prepTimeMinutes: 20 })
      .expect(201);

    await asAdmin('patch', `/admin/menu/items/${item.body.id}`)
      .send({ price: '340.00' })
      .expect(200);

    const auditor = ctx.app.get(AuditService);
    const audit = await auditor.list({ limit: 50 });
    const change = audit.data.find(
      (row) => row.action === 'menu.price_change' && row.entityId === item.body.id,
    );
    expect(change).toBeDefined();
    expect(change?.before).toMatchObject({ price: '300.00' });
    expect(change?.after).toMatchObject({ price: '340.00' });
  });

  it('MEN-04 bulk availability is one audited call and needs step-up', async () => {
    const categoryId = await category('Sides');
    const first = await asAdmin('post', '/admin/menu/items')
      .send({ categoryId, nameEn: 'Raita', nameBn: 'রায়তা', price: '60.00' })
      .expect(201);
    const second = await asAdmin('post', '/admin/menu/items')
      .send({ categoryId, nameEn: 'Pickle', nameBn: 'আচার', price: '30.00' })
      .expect(201);

    const noStepUp = await request(ctx.server)
      .patch('/admin/menu/items/availability')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ itemIds: [first.body.id, second.body.id], isAvailable: false })
      .expect(403);
    expect(noStepUp.body.code).toBe('STEP_UP_REQUIRED');

    const result = await asAdmin('patch', '/admin/menu/items/availability')
      .send({ itemIds: [first.body.id, second.body.id], isAvailable: false })
      .expect(200);
    expect(result.body.updated).toBe(2);

    const table = await makeTable(103);
    const menu = await request(ctx.server).get(`/t/${table.token}/menu`).expect(200);
    const dishes = menu.body.data.flatMap(
      (row: { items: { id: string; availableNow: boolean }[] }) => row.items,
    );
    expect(dishes.find((dish: { id: string }) => dish.id === first.body.id)?.availableNow).toBe(
      false,
    );
  });

  it('MEN-05 waiters and guests cannot write the menu; unknown ids are 404', async () => {
    await request(ctx.server)
      .post('/admin/menu/categories')
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .set('X-CSRF-Token', waiter.csrfToken)
      .send({ nameEn: 'Nope', nameBn: 'না' })
      .expect(403);

    await request(ctx.server)
      .patch(`/admin/menu/items/${randomUUID()}`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Step-Up-Token', adminStepUp)
      .send({ price: '10.00' })
      .expect(404);

    const table = await makeTable(104);
    await request(ctx.server)
      .get(`/t/${'a'.repeat(48)}/menu`)
      .expect(404);
    await request(ctx.server).get(`/t/${table.token}/menu/items/${randomUUID()}`).expect(404);
  });
});
