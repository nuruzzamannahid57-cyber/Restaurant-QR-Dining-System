import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import {
  ClamAvScanner,
  CLAM_SCANNER,
  InfectedDevScanner,
  MalwareScanner,
  PermissiveDevScanner,
} from './clamav.scanner';
import { UploadsController } from './uploads.controller';
import { UploadsService } from './uploads.service';

/**
 * Scanner selection is explicit: a real ClamAV when `CLAMAV_HOST` is set, and a
 * named stand-in only when `UPLOAD_SCANNER` asks for one. There is no implicit
 * "clean" path, so a deployment that forgets ClamAV fails closed instead of
 * publishing unscanned files.
 */
function scannerProvider() {
  // Read the environment inside the factory, not while the module file loads:
  // tests (and `docker run -e`) choose the scanner at start-up.
  return {
    provide: CLAM_SCANNER,
    useFactory: (): MalwareScanner => {
      const mode = process.env.UPLOAD_SCANNER;
      if (mode === 'mock-clean') return new PermissiveDevScanner();
      if (mode === 'mock-infected') return new InfectedDevScanner();
      return new ClamAvScanner(
        process.env.CLAMAV_HOST ?? null,
        Number.parseInt(process.env.CLAMAV_PORT ?? '3310', 10),
      );
    },
  };
}

@Module({
  imports: [AuditModule],
  controllers: [UploadsController],
  providers: [UploadsService, scannerProvider()],
  exports: [UploadsService],
})
export class UploadsModule {}
