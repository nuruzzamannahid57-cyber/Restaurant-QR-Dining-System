import {
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { ApiError } from '../common/problem';
import { AdminActor } from '../floor/tables.service';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { Public, RequireStepUp, Roles } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import { MAX_UPLOAD_BYTES } from './image.pipeline';
import { UploadsService } from './uploads.service';

/** The subset of Multer's file object the pipeline needs. */
interface UploadedImage {
  readonly buffer: Buffer;
  readonly originalname: string;
  readonly mimetype: string;
  readonly size: number;
}

const PURPOSES = new Set(['MENU_ITEM', 'CATEGORY', 'LOGO', 'OTHER']);

/**
 * Image intake for menu content. Step-up gated because a public image URL is part
 * of the menu, and the file is re-encoded and scanned before it is stored.
 */
@Controller()
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Post('admin/uploads')
  @HttpCode(201)
  @Roles('ADMIN')
  @RequireStepUp('MENU_WRITE')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  @RateLimit({ name: 'admin.upload', primary: { scope: 'account', burst: 30, windowSeconds: 300 } })
  async upload(
    @UploadedFile() file: UploadedImage | undefined,
    @Query('purpose') purpose: string | undefined,
    @Req() request: RequestWithUser,
  ) {
    if (!file) throw new ApiError('VALIDATION_FAILED', 'Attach an image in the `file` field.');
    const resolved = (purpose ?? 'OTHER').toUpperCase();
    if (!PURPOSES.has(resolved)) throw new ApiError('VALIDATION_FAILED', 'Unknown upload purpose.');
    const actor: AdminActor = { id: request.user!.id, role: request.user!.role };
    return this.uploads.store(file, resolved as 'MENU_ITEM' | 'CATEGORY' | 'LOGO' | 'OTHER', actor);
  }

  /**
   * Public, cookieless image delivery: the id is a random 128-bit value with no
   * personal meaning, so the response can be cached at the edge for a year.
   */
  @Get('media/:id')
  @Public()
  @Header('Cache-Control', 'public, max-age=31536000, immutable')
  @RateLimit({ name: 'media.get', primary: { scope: 'ip', burst: 600, windowSeconds: 60 } })
  async serve(@Param('id') id: string, @Res() response: Response): Promise<void> {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new ApiError('NOT_FOUND', 'No such image.');
    const buffer = await this.uploads.readClean(id);
    response.setHeader('Content-Type', 'image/webp');
    response.setHeader('Content-Length', String(buffer.length));
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.end(buffer);
  }
}
