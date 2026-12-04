import sharp from 'sharp';

/**
 * Image intake (D-16 / B7).
 *
 * Three separate jobs, deliberately in this order:
 *  1. **Sniff the bytes**, not the `Content-Type`. A polyglot file that claims to
 *     be a PNG is refused before anything decodes it.
 *  2. **Re-encode** through libvips: this is what actually removes EXIF (GPS,
 *     camera serials, thumbnails hiding payloads) and neutralises the usual image
 *     parser exploits, because the output is our encoder's output, not the
 *     uploader's.
 *  3. Only then is the result handed to the antivirus and stored.
 */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_INPUT_DIMENSION = 8000;
const MAX_OUTPUT_DIMENSION = 2000;

export type DetectedImageType = 'jpeg' | 'png' | 'webp' | 'gif';

export function detectImageType(buffer: Buffer): DetectedImageType | null {
  if (buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP')
    return 'webp';
  if (buffer.toString('ascii', 0, 4) === 'GIF8') return 'gif';
  return null;
}

export interface ReencodedImage {
  readonly buffer: Buffer;
  readonly width: number;
  readonly height: number;
  readonly mimeType: 'image/webp';
  readonly sourceType: DetectedImageType;
}

export class ImageRejected extends Error {
  constructor(
    readonly reason: 'TOO_LARGE' | 'UNSUPPORTED_TYPE' | 'TOO_MANY_PIXELS' | 'DECODE_FAILED',
    message: string,
  ) {
    super(message);
  }
}

/** Sniff → decode → strip metadata → re-encode. Returns webp bytes only. */
export async function reencodeImage(buffer: Buffer): Promise<ReencodedImage> {
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new ImageRejected('TOO_LARGE', 'Images must be 5 MB or smaller.');
  }

  const sourceType = detectImageType(buffer);
  if (!sourceType) {
    throw new ImageRejected(
      'UNSUPPORTED_TYPE',
      'Only JPEG, PNG, WebP and GIF images are accepted.',
    );
  }

  try {
    const pipeline = sharp(buffer, {
      limitInputPixels: MAX_INPUT_DIMENSION * MAX_INPUT_DIMENSION,
      animated: false,
    });
    const metadata = await pipeline.metadata();
    if (!metadata.width || !metadata.height) {
      throw new ImageRejected('DECODE_FAILED', 'That file is not a readable image.');
    }
    if (metadata.width > MAX_INPUT_DIMENSION || metadata.height > MAX_INPUT_DIMENSION) {
      throw new ImageRejected('TOO_MANY_PIXELS', 'That image is too large.');
    }

    // `rotate()` applies EXIF orientation and then drops the tag, so the picture
    // looks right without carrying the metadata that described it.
    const { data, info } = await pipeline
      .rotate()
      .resize({
        width: MAX_OUTPUT_DIMENSION,
        height: MAX_OUTPUT_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 82, effort: 4 })
      .toBuffer({ resolveWithObject: true });

    return {
      buffer: data,
      width: info.width,
      height: info.height,
      mimeType: 'image/webp',
      sourceType,
    };
  } catch (error) {
    if (error instanceof ImageRejected) throw error;
    throw new ImageRejected('DECODE_FAILED', 'That image could not be decoded.');
  }
}
