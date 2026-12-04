import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { TablesService } from '../floor/tables.service';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { Public } from '../security/decorators';
import { MenuService } from './menu.service';

/**
 * The menu a guest may see, scoped by the table they scanned. The token is checked
 * before anything is read, so a retired QR cannot enumerate the menu either.
 */
@Controller('t/:token/menu')
@Public()
export class GuestMenuController {
  constructor(
    private readonly menu: MenuService,
    private readonly tables: TablesService,
  ) {}

  @Get()
  @RateLimit({
    name: 'guest.menu',
    primary: { scope: 'ip', burst: 120, windowSeconds: 60 },
    offSite: { scope: 'ip', burst: 60, windowSeconds: 60 },
  })
  async list(@Param('token') token: string) {
    await this.tables.resolveToken(token);
    return { data: await this.menu.guestMenu() };
  }

  @Get('items/:id')
  @RateLimit({ name: 'guest.menu_item', primary: { scope: 'ip', burst: 240, windowSeconds: 60 } })
  async item(@Param('token') token: string, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.tables.resolveToken(token);
    return this.menu.guestItem(id);
  }
}
