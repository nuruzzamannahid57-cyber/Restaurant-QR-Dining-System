import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ZodBody } from '../common/zod.pipe';
import { AdminActor } from '../floor/tables.service';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { RequireStepUp, Roles } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import {
  BulkAvailabilityBody,
  CreateAddOnBody,
  CreateCategoryBody,
  CreateItemBody,
  UpdateAddOnBody,
  UpdateCategoryBody,
  UpdateItemBody,
  bulkAvailabilitySchema,
  createAddOnSchema,
  createCategorySchema,
  createItemSchema,
  linkAddOnSchema,
  updateAddOnSchema,
  updateCategorySchema,
  updateItemSchema,
} from './menu.dto';
import { MenuService } from './menu.service';

/**
 * Menu administration. Prices, availability and structure are money-adjacent, so
 * every write needs a step-up token (MENU_WRITE) and lands in the audit chain.
 */
@Controller('admin/menu')
@Roles('ADMIN')
export class AdminMenuController {
  constructor(private readonly menu: MenuService) {}

  @Get('categories')
  @RateLimit({
    name: 'admin.menu.categories',
    primary: { scope: 'account', burst: 120, windowSeconds: 60 },
  })
  async categories() {
    return { data: await this.menu.listCategories() };
  }

  @Post('categories')
  @HttpCode(201)
  @RequireStepUp('MENU_WRITE')
  @RateLimit({
    name: 'admin.menu.category_create',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async createCategory(
    @Body(new ZodBody(createCategorySchema)) body: CreateCategoryBody,
    @Req() request: RequestWithUser,
  ) {
    return this.menu.createCategory(body, actorOf(request));
  }

  @Patch('categories/:id')
  @RequireStepUp('MENU_WRITE')
  @RateLimit({
    name: 'admin.menu.category_update',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async updateCategory(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodBody(updateCategorySchema)) body: UpdateCategoryBody,
    @Req() request: RequestWithUser,
  ) {
    return this.menu.updateCategory(id, body, actorOf(request));
  }

  @Get('items')
  @RateLimit({
    name: 'admin.menu.items',
    primary: { scope: 'account', burst: 120, windowSeconds: 60 },
  })
  async items(@Query('categoryId') categoryId?: string) {
    return { data: await this.menu.listItems(categoryId) };
  }

  @Post('items')
  @HttpCode(201)
  @RequireStepUp('MENU_WRITE')
  @RateLimit({
    name: 'admin.menu.item_create',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async createItem(
    @Body(new ZodBody(createItemSchema)) body: CreateItemBody,
    @Req() request: RequestWithUser,
  ) {
    return this.menu.createItem(body, actorOf(request));
  }

  @Patch('items/availability')
  @RequireStepUp('MENU_WRITE')
  @RateLimit({
    name: 'admin.menu.availability',
    primary: { scope: 'account', burst: 120, windowSeconds: 60 },
  })
  async availability(
    @Body(new ZodBody(bulkAvailabilitySchema)) body: BulkAvailabilityBody,
    @Req() request: RequestWithUser,
  ) {
    return this.menu.setAvailability(body, actorOf(request));
  }

  @Patch('items/:id')
  @RequireStepUp('MENU_WRITE')
  @RateLimit({
    name: 'admin.menu.item_update',
    primary: { scope: 'account', burst: 120, windowSeconds: 60 },
  })
  async updateItem(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodBody(updateItemSchema)) body: UpdateItemBody,
    @Req() request: RequestWithUser,
  ) {
    return this.menu.updateItem(id, body, actorOf(request));
  }

  @Post('items/:id/add-ons')
  @HttpCode(201)
  @RequireStepUp('MENU_WRITE')
  @RateLimit({
    name: 'admin.menu.item_add_on',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async linkAddOn(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodBody(linkAddOnSchema)) body: { addOnId: string },
    @Req() request: RequestWithUser,
  ) {
    await this.menu.linkAddOn(id, body.addOnId, actorOf(request));
    return { ok: true };
  }

  @Get('add-ons')
  @RateLimit({
    name: 'admin.menu.add_ons',
    primary: { scope: 'account', burst: 120, windowSeconds: 60 },
  })
  async addOns() {
    return { data: await this.menu.listAddOns() };
  }

  @Post('add-ons')
  @HttpCode(201)
  @RequireStepUp('MENU_WRITE')
  @RateLimit({
    name: 'admin.menu.add_on_create',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async createAddOn(
    @Body(new ZodBody(createAddOnSchema)) body: CreateAddOnBody,
    @Req() request: RequestWithUser,
  ) {
    return this.menu.createAddOn(body, actorOf(request));
  }

  @Patch('add-ons/:id')
  @RequireStepUp('MENU_WRITE')
  @RateLimit({
    name: 'admin.menu.add_on_update',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async updateAddOn(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodBody(updateAddOnSchema)) body: UpdateAddOnBody,
    @Req() request: RequestWithUser,
  ) {
    return this.menu.updateAddOn(id, body, actorOf(request));
  }
}

function actorOf(request: RequestWithUser): AdminActor {
  return { id: request.user!.id, role: request.user!.role };
}
