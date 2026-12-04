import { connect, Socket } from 'node:net';
import { Injectable, Logger } from '@nestjs/common';

export type ScanVerdict = 'CLEAN' | 'INFECTED' | 'UNAVAILABLE';

export interface MalwareScanner {
  scan(buffer: Buffer): Promise<{ verdict: ScanVerdict; signature?: string }>;
}

export const CLAM_SCANNER = Symbol('CLAM_SCANNER');

/**
 * ClamAV client over the INSTREAM protocol.
 *
 * The scan runs on the *re-encoded* bytes, so what is checked is exactly what will
 * be served. A scanner that cannot be reached is not treated as "clean": the
 * service refuses the upload instead (fail closed), because a quarantine that
 * silently lets everything through is worse than no upload button.
 */
@Injectable()
export class ClamAvScanner implements MalwareScanner {
  private readonly logger = new Logger(ClamAvScanner.name);

  constructor(
    private readonly host: string | null,
    private readonly port: number,
    private readonly timeoutMs = 10_000,
  ) {}

  scan(buffer: Buffer): Promise<{ verdict: ScanVerdict; signature?: string }> {
    if (!this.host) return Promise.resolve({ verdict: 'UNAVAILABLE' });

    return new Promise((resolve) => {
      let outcome: { verdict: ScanVerdict; signature?: string } | null = null;
      let response = '';
      const socket: Socket = connect({ host: this.host as string, port: this.port });
      const finish = (result: { verdict: ScanVerdict; signature?: string }) => {
        if (outcome) return;
        outcome = result;
        socket.destroy();
        resolve(result);
      };

      socket.setTimeout(this.timeoutMs, () => finish({ verdict: 'UNAVAILABLE' }));
      socket.on('error', (error) => {
        this.logger.warn(`ClamAV connection failed: ${error.message}`);
        finish({ verdict: 'UNAVAILABLE' });
      });
      socket.on('data', (chunk) => {
        response += chunk.toString('utf8');
        if (response.includes('\0') || response.includes('\n')) {
          if (response.includes('FOUND')) {
            const signature = /: (.+) FOUND/.exec(response)?.[1]?.trim();
            finish({ verdict: 'INFECTED', signature });
          } else if (response.includes('OK')) {
            finish({ verdict: 'CLEAN' });
          }
        }
      });
      socket.on('close', () => {
        if (!outcome) {
          finish({ verdict: response.includes('FOUND') ? 'INFECTED' : 'UNAVAILABLE' });
        }
      });

      socket.write('zINSTREAM\0');
      const size = Buffer.alloc(4);
      size.writeUInt32BE(buffer.length, 0);
      socket.write(size);
      socket.write(buffer);
      socket.write(Buffer.from([0, 0, 0, 0]));
    });
  }
}

/**
 * Explicitly-selected stand-in for development and tests. It never claims a file
 * is clean by accident: the caller must ask for it by name.
 */
@Injectable()
export class PermissiveDevScanner implements MalwareScanner {
  scan(): Promise<{ verdict: ScanVerdict }> {
    return Promise.resolve({ verdict: 'CLEAN' });
  }
}

@Injectable()
export class InfectedDevScanner implements MalwareScanner {
  scan(): Promise<{ verdict: ScanVerdict }> {
    return Promise.resolve({ verdict: 'INFECTED', signature: 'Eicar-Test-Signature' });
  }
}
