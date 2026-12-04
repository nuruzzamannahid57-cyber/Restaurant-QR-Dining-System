import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/problem';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { UploadRow } from '../database/step4.types';
import { AdminActor } from '../floor/tables.service';
import { CLAM_SCANNER, MalwareScanner } from './clamav.scanner';
import { ImageRejected, MAX_UPLOAD_BYTES, reencodeImage } from './image.pipeline';

export interface StoredImage {
  readonly id: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly byteSize: number;
}

/**
 * Upload intake.
 *
 * A file only becomes public after it has been sniffed, re-encoded, scanned and
 * written under a random name outside the web root. Anything that fails is either
 * rejected outright (bad bytes) or stored in quarantine with a record saying why —
 * never silently dropped, because "where did that image go" is a support call.
 */
@Injectable()
export class UploadsService {
  private readonly logger = new Logger(UploadsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLAM_SCANNER) private readonly scanner: MalwareScanner,
    private readonly audit: AuditService,
  ) {}

  static get rootDir(): string {
    return process.env.UPLOAD_DIR ?? join(tmpdir(), 'qrdining-uploads');
  }

  async store(
    file: { buffer: Buffer; originalname: string; mimetype: string; size: number },
    purpose: UploadRow['purpose'],
    actor: AdminActor,
  ): Promise<StoredImage> {
    if (!file || file.size === 0) {
      throw new ApiError('VALIDATION_FAILED', 'Attach an image in the `file` field.');
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      throw new ApiError('PAYLOAD_TOO_LARGE', 'Images must be 5 MB or smaller.');
    }

    let reencoded;
    try {
      reencoded = await reencodeImage(file.buffer);
    } catch (error) {
      if (error instanceof ImageRejected) {
        throw new ApiError('UPLOAD_REJECTED', error.message);
      }
      throw error;
    }

    const scan = await this.scanner.scan(reencoded.buffer);
    if (scan.verdict === 'UNAVAILABLE') {
      // Fail closed: an unscanned image is not publishable.
      throw new ApiError(
        'SCANNER_UNAVAILABLE',
        'Image scanning is unavailable. Try again shortly.',
      );
    }

    const storageKey = `${randomUUID()}.webp`;
    const directory = join(
      UploadsService.rootDir,
      scan.verdict === 'CLEAN' ? 'clean' : 'quarantine',
    );
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, storageKey), reencoded.buffer, { mode: 0o640 });

    const upload = await this.db.uploads.create({
      purpose,
      status: scan.verdict === 'CLEAN' ? 'CLEAN' : 'INFECTED',
      originalName: file.originalname.slice(0, 200),
      mimeType: reencoded.mimeType,
      byteSize: reencoded.buffer.length,
      storageKey: `${scan.verdict === 'CLEAN' ? 'clean' : 'quarantine'}/${storageKey}`,
      publicUrl: scan.verdict === 'CLEAN' ? `/media/${storageKey.replace('.webp', '')}` : null,
      uploadedById: actor.id,
      rejectionReason: scan.verdict === 'INFECTED' ? (scan.signature ?? 'malware') : null,
      scannedAt: new Date(),
    });

    await this.audit.record({
      action: scan.verdict === 'CLEAN' ? 'upload.accepted' : 'upload.quarantined',
      entity: 'Upload',
      entityId: upload.id,
      metadata: {
        purpose,
        sourceType: reencoded.sourceType,
        bytes: reencoded.buffer.length,
        signature: scan.signature ?? null,
      },
      actorId: actor.id,
    });

    if (scan.verdict === 'INFECTED') {
      this.logger.warn(`upload quarantined: ${scan.signature ?? 'unknown signature'}`);
      throw new ApiError('UPLOAD_INFECTED', 'That file was rejected by the malware scanner.');
    }

    return {
      id: upload.id,
      url: `/media/${storageKey.replace('.webp', '')}`,
      width: reencoded.width,
      height: reencoded.height,
      byteSize: reencoded.buffer.length,
    };
  }

  /** Serves only CLEAN uploads; anything else is a 404, not a 403. */
  async readClean(storageId: string): Promise<Buffer> {
    // The id arrives from the URL, so it is validated before it is ever used to
    // build a path: a UUID has no separators, and a row we do not have is a 404
    // whether or not a file happens to exist at that path.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(storageId)) {
      throw new ApiError('NOT_FOUND', 'No such image.');
    }
    // The URL carries the storage key, not the row id: look the row up by the key
    // and require it to be CLEAN, so an id can never address a file we did not
    // accept — quarantined or otherwise.
    const key = `clean/${storageId}.webp`;
    const row = await this.db.uploads.byStorageKey(key);
    if (!row || row.status !== 'CLEAN') throw new ApiError('NOT_FOUND', 'No such image.');
    try {
      return await readFile(join(UploadsService.rootDir, key));
    } catch {
      throw new ApiError('NOT_FOUND', 'No such image.');
    }
  }
}
