import { Inject, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/problem';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { AddOnRow, CategoryRow, MenuItemRow } from '../database/step4.types';
import { AdminActor } from '../floor/tables.service';
import { isOrderableNow } from './availability';
import {
  BulkAvailabilityBody,
  CreateAddOnBody,
  CreateCategoryBody,
  CreateItemBody,
  UpdateAddOnBody,
  UpdateCategoryBody,
  UpdateItemBody,
} from './menu.dto';
import { MenuItemView } from '../floor/floor.view';

export interface GuestMenuCategory {
  readonly id: string;
  readonly nameEn: string;
  readonly nameBn: string;
  readonly descriptionEn: string | null;
  readonly descriptionBn: string | null;
  readonly imageUrl: string | null;
  readonly items: MenuItemView[];
}

/**
 * The menu.
 *
 * Two rules drive the shape of this service:
 *  * guests see one composition of the menu (active categories, orderable items),
 *    assembled server-side, so the phone cannot ask for a hidden or inactive item;
 *  * every write is audited with a before/after snapshot, because a price change
 *    is exactly the sort of thing a dispute turns on.
 */
@Injectable()
export class MenuService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  // ── guest view ────────────────────────────────────────────────────────

  async guestMenu(now: Date = new Date()): Promise<GuestMenuCategory[]> {
    const categories = (await this.db.categories.list()).filter((category) => category.isActive);
    const items = await this.db.menuItems.list({ activeOnly: true });
    const result: GuestMenuCategory[] = [];

    for (const category of categories) {
      const own = items.filter((item) => item.categoryId === category.id);
      const views: MenuItemView[] = [];
      for (const item of own) {
        views.push(await this.toView(item, now));
      }
      if (views.length === 0) continue;
      result.push({
        id: category.id,
        nameEn: category.nameEn,
        nameBn: category.nameBn,
        descriptionEn: category.descriptionEn,
        descriptionBn: category.descriptionBn,
        imageUrl: category.imageUrl,
        items: views,
      });
    }

    return result;
  }

  async guestItem(id: string, now: Date = new Date()): Promise<MenuItemView> {
    const item = await this.db.menuItems.byId(id);
    if (!item || !item.isActive) throw new ApiError('NOT_FOUND', 'No such dish.');
    return this.toView(item, now);
  }

  // ── categories ────────────────────────────────────────────────────────

  async listCategories(): Promise<CategoryRow[]> {
    return this.db.categories.list();
  }

  async createCategory(body: CreateCategoryBody, actor: AdminActor): Promise<CategoryRow> {
    const category = await this.db.categories.create({
      nameEn: body.nameEn,
      nameBn: body.nameBn,
      descriptionEn: body.descriptionEn ?? null,
      descriptionBn: body.descriptionBn ?? null,
      imageUrl: body.imageUrl ?? null,
      sortOrder: body.sortOrder ?? 0,
      isActive: body.isActive ?? true,
    });

    await this.audit.record({
      action: 'menu.category_create',
      entity: 'Category',
      entityId: category.id,
      after: { nameEn: category.nameEn, nameBn: category.nameBn },
      actorId: actor.id,
    });

    return category;
  }

  async updateCategory(
    id: string,
    body: UpdateCategoryBody,
    actor: AdminActor,
  ): Promise<CategoryRow> {
    const before = await this.db.categories.byId(id);
    if (!before) throw new ApiError('NOT_FOUND', 'No such category.');
    const updated = await this.db.categories.update(id, body);

    await this.audit.record({
      action: 'menu.category_update',
      entity: 'Category',
      entityId: id,
      before: { nameEn: before.nameEn, isActive: before.isActive, sortOrder: before.sortOrder },
      after: { nameEn: updated.nameEn, isActive: updated.isActive, sortOrder: updated.sortOrder },
      actorId: actor.id,
    });

    return updated;
  }

  // ── items ─────────────────────────────────────────────────────────────

  async listItems(categoryId?: string): Promise<MenuItemRow[]> {
    return this.db.menuItems.list(categoryId ? { categoryId } : undefined);
  }

  async createItem(body: CreateItemBody, actor: AdminActor): Promise<MenuItemRow> {
    const category = await this.db.categories.byId(body.categoryId);
    if (!category) throw new ApiError('MENU_CATEGORY_INVALID', 'That category does not exist.');

    const item = await this.db.menuItems.create({
      categoryId: body.categoryId,
      nameEn: body.nameEn,
      nameBn: body.nameBn,
      descriptionEn: body.descriptionEn ?? null,
      descriptionBn: body.descriptionBn ?? null,
      price: body.price,
      imageUrl: body.imageUrl ?? null,
      prepTimeMinutes: body.prepTimeMinutes ?? 15,
      station: body.station ?? 'MAIN',
      isVeg: body.isVeg ?? true,
      isAvailable: body.isAvailable ?? true,
      availableFrom: body.availableFrom ?? null,
      availableTo: body.availableTo ?? null,
      sortOrder: body.sortOrder ?? 0,
      spicyOptions: body.spicyOptions,
    });

    await this.audit.record({
      action: 'menu.item_create',
      entity: 'MenuItem',
      entityId: item.id,
      after: { nameEn: item.nameEn, price: item.price, categoryId: item.categoryId },
      actorId: actor.id,
    });

    return item;
  }

  /**
   * Updates a dish. A price change is audited separately from the rest of the row
   * so a dispute can be answered with "who changed ৳320 to ৳380, and when".
   */
  async updateItem(id: string, body: UpdateItemBody, actor: AdminActor): Promise<MenuItemRow> {
    const before = await this.db.menuItems.byId(id);
    if (!before) throw new ApiError('NOT_FOUND', 'No such dish.');

    const updated = await this.db.menuItems.update(id, body);
    const priceChanged = body.price !== undefined && body.price !== before.price;

    await this.audit.record({
      action: priceChanged ? 'menu.price_change' : 'menu.item_update',
      entity: 'MenuItem',
      entityId: id,
      before: { price: before.price, isAvailable: before.isAvailable, isActive: before.isActive },
      after: { price: updated.price, isAvailable: updated.isAvailable, isActive: updated.isActive },
      metadata: { fields: Object.keys(body) },
      actorId: actor.id,
    });

    return updated;
  }

  /** The "sold out / back on" switch the floor uses dozens of times a service. */
  async setAvailability(
    body: BulkAvailabilityBody,
    actor: AdminActor,
  ): Promise<{ updated: number }> {
    let updated = 0;
    for (const id of body.itemIds) {
      const item = await this.db.menuItems.byId(id);
      if (!item) continue;
      if (item.isAvailable === body.isAvailable) continue;
      await this.db.menuItems.update(id, { isAvailable: body.isAvailable });
      updated += 1;
    }

    await this.audit.record({
      action: 'menu.availability',
      entity: 'MenuItem',
      after: { itemIds: body.itemIds, isAvailable: body.isAvailable, updated },
      actorId: actor.id,
    });

    return { updated };
  }

  // ── add-ons ───────────────────────────────────────────────────────────

  async listAddOns(): Promise<AddOnRow[]> {
    return this.db.addOns.list();
  }

  async createAddOn(body: CreateAddOnBody, actor: AdminActor): Promise<AddOnRow> {
    const addOn = await this.db.addOns.create({
      nameEn: body.nameEn,
      nameBn: body.nameBn,
      price: body.price,
      isAvailable: body.isAvailable ?? true,
    });

    await this.audit.record({
      action: 'menu.add_on_create',
      entity: 'AddOn',
      entityId: addOn.id,
      after: { nameEn: addOn.nameEn, price: addOn.price },
      actorId: actor.id,
    });

    return addOn;
  }

  async updateAddOn(id: string, body: UpdateAddOnBody, actor: AdminActor): Promise<AddOnRow> {
    const before = await this.db.addOns.byId(id);
    if (!before) throw new ApiError('NOT_FOUND', 'No such add-on.');
    const updated = await this.db.addOns.update(id, body);

    await this.audit.record({
      action: before.price !== updated.price ? 'menu.add_on_price_change' : 'menu.add_on_update',
      entity: 'AddOn',
      entityId: id,
      before: { price: before.price, isAvailable: before.isAvailable },
      after: { price: updated.price, isAvailable: updated.isAvailable },
      actorId: actor.id,
    });

    return updated;
  }

  async linkAddOn(itemId: string, addOnId: string, actor: AdminActor): Promise<void> {
    const item = await this.db.menuItems.byId(itemId);
    if (!item) throw new ApiError('NOT_FOUND', 'No such dish.');
    const addOn = await this.db.addOns.byId(addOnId);
    if (!addOn) throw new ApiError('NOT_FOUND', 'No such add-on.');

    await this.db.addOns.linkToItem(itemId, addOnId);
    await this.audit.record({
      action: 'menu.add_on_link',
      entity: 'MenuItem',
      entityId: itemId,
      after: { addOnId },
      actorId: actor.id,
    });
  }

  // ── shared view assembly ──────────────────────────────────────────────

  async toView(item: MenuItemRow, now: Date = new Date()): Promise<MenuItemView> {
    const spicy = await this.db.spicyOptions.byItem(item.id);
    const addOns = await this.db.addOns.listForItem(item.id);

    return {
      id: item.id,
      categoryId: item.categoryId,
      nameEn: item.nameEn,
      nameBn: item.nameBn,
      descriptionEn: item.descriptionEn,
      descriptionBn: item.descriptionBn,
      price: item.price,
      imageUrl: item.imageUrl,
      prepTimeMinutes: item.prepTimeMinutes,
      station: item.station,
      isVeg: item.isVeg,
      isAvailable: item.isAvailable,
      availableNow: isOrderableNow(item, now),
      availableFrom: item.availableFrom,
      availableTo: item.availableTo,
      avgRating: item.avgRating,
      reviewCount: item.reviewCount,
      spicyOptions: spicy.map((option) => ({
        id: option.id,
        nameEn: option.nameEn,
        nameBn: option.nameBn,
        isDefault: option.isDefault,
      })),
      addOns: addOns
        .filter((addOn) => addOn.isActive && addOn.isAvailable)
        .map((addOn) => ({
          id: addOn.id,
          nameEn: addOn.nameEn,
          nameBn: addOn.nameBn,
          price: addOn.price,
        })),
    };
  }
}
