import { BadRequestException, ConflictException } from '@nestjs/common';
import { createRequire } from 'node:module';

export interface AccountProfile {
  encryptedPhone?: string;
  nickname: string;
  avatarUrl: string;
  version: number;
}

interface PngImage {
  width: number;
  height: number;
  data: Buffer;
}
const { PNG } = createRequire(import.meta.url)('pngjs') as {
  PNG: { sync: { read(bytes: Buffer): PngImage; write(image: PngImage): Buffer } };
};
const avatarLimit = 72 * 1024;

function cleanAvatar(value: unknown): string {
  if (value === '') return '';
  if (typeof value !== 'string' || value.length > 24 + Math.ceil(avatarLimit / 3) * 4
    || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new BadRequestException('头像格式无效，请重新选择');
  }
  const bytes = Buffer.from(value.slice('data:image/png;base64,'.length), 'base64');
  if (bytes.length < 33 || bytes.length > avatarLimit
    || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
    || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw new BadRequestException('头像格式无效，请重新选择');
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width < 1 || height < 1 || width > 128 || height > 128) {
    throw new BadRequestException('头像尺寸过大，请重新选择');
  }
  try {
    const decoded = PNG.sync.read(bytes);
    // Re-encode only pixels: never retain metadata, trailing content or client paths.
    const clean = PNG.sync.write({ width: decoded.width, height: decoded.height, data: decoded.data });
    if (clean.length > avatarLimit) throw new Error('size');
    return 'data:image/png;base64,' + clean.toString('base64');
  } catch {
    throw new BadRequestException('头像损坏，请重新选择');
  }
}

export function accountProfile(value: unknown): AccountProfile {
  const profile = value as Partial<AccountProfile> | undefined;
  const protectedPhone = typeof profile?.encryptedPhone === 'string' ? { encryptedPhone: profile.encryptedPhone } : {};
  if (!profile || typeof profile.nickname !== 'string' || typeof profile.avatarUrl !== 'string'
    || !Number.isSafeInteger(profile.version) || Number(profile.version) < 1) {
    return { nickname: '', avatarUrl: '', version: 0, ...protectedPhone };
  }
  return { nickname: profile.nickname, avatarUrl: profile.avatarUrl, version: Number(profile.version), ...protectedPhone };
}

export function updateAccountProfile(current: unknown, body: unknown): AccountProfile {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('资料格式无效');
  }
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(key => !['nickname', 'avatarUrl', 'version'].includes(key))) {
    throw new BadRequestException('只能修改头像与昵称');
  }
  if (typeof input.nickname !== 'string' || !input.nickname.trim()
    || [...input.nickname.trim()].length > 32 || /[\u0000-\u001f\u007f-\u009f]/u.test(input.nickname)) {
    throw new BadRequestException('请输入1至32字昵称');
  }
  const previous = accountProfile(current);
  if (!Number.isSafeInteger(input.version) || input.version !== previous.version) {
    throw new ConflictException('资料已更新，请重新打开后修改');
  }
  return {
    ...previous,
    nickname: input.nickname.trim(),
    avatarUrl: Object.hasOwn(input, 'avatarUrl') ? cleanAvatar(input.avatarUrl) : previous.avatarUrl,
    version: previous.version + 1,
  };
}
