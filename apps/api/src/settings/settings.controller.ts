import { Body, Controller, Get, Patch, Req } from '@nestjs/common';
import { Roles, RequireStepUp } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { ZodBody } from '../common/zod.pipe';
import { SettingsService } from './settings.service';
import { SettingsPatch, settingsPatchSchema } from './dto';
import { SettingsView } from './settings.view';

@Controller('admin/settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  /** Cashiers need to read the VAT/service-charge values the bill will use. */
  @Get()
  @Roles('ADMIN', 'CASHIER')
  @RateLimit({
    name: 'admin.settings.read',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async get(): Promise<SettingsView> {
    return this.settings.get();
  }

  @Patch()
  @Roles('ADMIN')
  @RequireStepUp('SETTINGS')
  @RateLimit({
    name: 'admin.settings.update',
    primary: { scope: 'account', burst: 10, windowSeconds: 60 },
  })
  async update(
    @Body(new ZodBody(settingsPatchSchema)) body: SettingsPatch,
    @Req() request: RequestWithUser,
  ): Promise<SettingsView> {
    return this.settings.update({ id: request.user!.id }, body);
  }
}
