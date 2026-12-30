import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { UTApi } from 'uploadthing/server';
import { jsonError, jsonOk, requireAdminApi } from '@/lib/intelligence/http';
import { IntelligenceError } from '@/lib/intelligence/service';
import { slugSchema, uploadthingLogoUrlSchema } from '@/lib/intelligence/validation';

export const runtime = 'nodejs';

const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const MAX_LOGO_DIMENSION = 512;
const WEBP_QUALITY = 82;

type ImageFormat = { ext: string; mime: string; convertToWebP: boolean };

function detectImageFormat(buf: Buffer): ImageFormat | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: 'png', mime: 'image/png', convertToWebP: true };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg', convertToWebP: true };
  }
  if (buf.length >= 6 && buf.subarray(0, 6).toString('ascii').startsWith('GIF8')) {
    return { ext: 'gif', mime: 'image/gif', convertToWebP: false };
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: 'webp', mime: 'image/webp', convertToWebP: false };
  }
  return null;
}

async function optimizeLogo(buf: Buffer, format: ImageFormat): Promise<{ data: Buffer; ext: string; mime: string }> {
  if (!format.convertToWebP) {
    return { data: buf, ext: format.ext, mime: format.mime };
  }
  try {
    const data = await sharp(buf, { failOn: 'error' })
      .rotate()
      .resize({ width: MAX_LOGO_DIMENSION, height: MAX_LOGO_DIMENSION, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: WEBP_QUALITY, effort: 4 })
      .toBuffer();
    return { data, ext: 'webp', mime: 'image/webp' };
  } catch (err) {
    console.error('[provider logo] WebP conversion failed:', err);
    throw new IntelligenceError(400, 'INVALID_IMAGE', 'Unable to decode and convert the image to WebP.');
  }
}

export async function POST(request: Request) {
  try {
    await requireAdminApi();
    if (!process.env.UPLOADTHING_TOKEN) {
      throw new IntelligenceError(
        500,
        'UPLOADTHING_NOT_CONFIGURED',
        'UPLOADTHING_TOKEN is not configured in the environment.'
      );
    }

    const form = await request.formData().catch(() => {
      throw new IntelligenceError(400, 'INVALID_FORM', 'Request must be multipart/form-data.');
    });
    const file = form.get('file');
    if (!(file instanceof File)) {
      throw new IntelligenceError(400, 'FILE_REQUIRED', 'An image file is required.');
    }
    if (file.size === 0 || file.size > MAX_LOGO_BYTES) {
      throw new IntelligenceError(400, 'INVALID_FILE_SIZE', 'Logo must be between 1 byte and 2 MB.');
    }

    const input = Buffer.from(await file.arrayBuffer());
    const format = detectImageFormat(input);
    if (!format) {
      throw new IntelligenceError(400, 'INVALID_IMAGE', 'Only PNG, JPEG, WebP and GIF logos are allowed.');
    }
    if (file.type && file.type !== format.mime) {
      throw new IntelligenceError(400, 'INVALID_IMAGE', 'File content does not match its MIME type.');
    }

    const optimized = await optimizeLogo(input, format);
    const rawSlug = form.get('slug');
    const slug = typeof rawSlug === 'string' ? slugSchema.safeParse(rawSlug) : null;
    const prefix = slug?.success ? slug.data.slice(0, 40) : 'logo';
    const filename = `${prefix}-${randomUUID().slice(0, 8)}.${optimized.ext}`;

    const utapi = new UTApi();
    const result = await utapi.uploadFiles(new File([optimized.data], filename, { type: optimized.mime }));
    if (result.error || !result.data) {
      console.error('[provider logo] UploadThing upload failed:', result.error);
      throw new IntelligenceError(
        502,
        'UPLOADTHING_ERROR',
        result.error?.message ?? 'UploadThing rejected the logo upload.'
      );
    }
    const url = uploadthingLogoUrlSchema.parse(result.data.ufsUrl);

    return jsonOk({
      url,
      filename,
      key: result.data.key,
      size: optimized.data.length,
      sourceSize: input.length,
      convertedToWebP: format.convertToWebP
    });
  } catch (err) {
    return jsonError(err);
  }
}
