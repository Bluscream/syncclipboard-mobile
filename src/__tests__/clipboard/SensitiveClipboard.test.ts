jest.mock('@/utils/index', () => ({
  isTextInvalid: (text?: string | null) => !text,
}));

jest.mock('expo-clipboard', () => ({
  getStringAsync: jest.fn(),
  hasStringAsync: jest.fn(),
  hasImageAsync: jest.fn(),
}));

jest.mock('shizuku-clipboard', () => ({
  isShizukuAvailable: jest.fn(() => true),
  hasShizukuPermission: jest.fn(() => true),
  isSensitiveViaShizuku: jest.fn(),
}));

jest.mock('clipboard-overlay', () => ({
  isSensitiveViaOverlay: jest.fn(),
}));

jest.mock('@/services/overlay/OverlayManager', () => ({
  acquireClipboardOverlay: jest.fn(),
  dismissClipboardOverlay: jest.fn(),
}));

jest.mock('@/services/ConfigService', () => ({
  configService: { getConfig: jest.fn() },
}));

jest.mock('native-util', () => ({
  nativeHasClipboardImage: jest.fn(),
  nativeIsClipboardSensitive: jest.fn(),
  nativeSaveClipboardImageToFile: jest.fn(),
  nativeSetClipboardImageFromFile: jest.fn(),
}));

jest.mock('@/utils/hash', () => ({
  calculateTextHashAndSize: jest.fn().mockResolvedValue({ hash: 'text-hash', byteLength: 13 }),
  calculateFileHash: jest.fn(),
}));

jest.mock('@/storage/HistoryStorage', () => ({
  historyStorage: {
    getItem: jest.fn().mockResolvedValue(null),
    getItemByLocalHash: jest.fn().mockResolvedValue(null),
  },
}));

import { Platform } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as shizukuModule from 'shizuku-clipboard';
import * as overlayModule from 'clipboard-overlay';
import {
  nativeHasClipboardImage,
  nativeIsClipboardSensitive,
  nativeSaveClipboardImageToFile,
} from 'native-util';
import { acquireClipboardOverlay } from '@/services/overlay/OverlayManager';
import { configService } from '@/services/ConfigService';
import { isSensitiveAsync } from '@/utils/clipboardProxy';
import { localClipboard } from '@/services/clipboard/LocalClipboard';

const mockGetConfig = configService.getConfig as jest.Mock;
const mockShizukuSensitive = shizukuModule.isSensitiveViaShizuku as jest.Mock;
const mockOverlaySensitive = overlayModule.isSensitiveViaOverlay as jest.Mock;
const mockNativeSensitive = nativeIsClipboardSensitive as jest.Mock;
const mockAcquireOverlay = acquireClipboardOverlay as jest.Mock;
const mockGetString = Clipboard.getStringAsync as jest.Mock;
const mockHasString = Clipboard.hasStringAsync as jest.Mock;
const mockSaveImage = nativeSaveClipboardImageToFile as jest.Mock;
const mockHasImage = nativeHasClipboardImage as jest.Mock;

describe('clipboard content marked as sensitive', () => {
  beforeEach(() => {
    Platform.OS = 'android';
    jest.clearAllMocks();
    mockGetConfig.mockResolvedValue({ enableShizukuClipboard: false });
    mockAcquireOverlay.mockResolvedValue(null);
    mockNativeSensitive.mockResolvedValue(false);
    mockHasString.mockResolvedValue(true);
  });

  it('is neither read nor returned for upload or history', async () => {
    mockNativeSensitive.mockResolvedValue(true);
    mockGetString.mockResolvedValue('hunter2');

    await expect(localClipboard.getClipboardContent()).resolves.toBeNull();
    expect(mockGetString).not.toHaveBeenCalled();
  });

  it('does not affect ordinary text', async () => {
    mockGetString.mockResolvedValue('ordinary text');

    await expect(localClipboard.getClipboardContent()).resolves.toMatchObject({
      type: 'Text',
      text: 'ordinary text',
    });
  });

  it('is dropped when it replaces ordinary text during the read', async () => {
    mockNativeSensitive.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    mockGetString.mockResolvedValue('hunter2');

    await expect(localClipboard.getClipboardContent()).resolves.toBeNull();
    expect(mockGetString).toHaveBeenCalledTimes(1);
  });

  it('is not saved when it is an image', async () => {
    mockNativeSensitive.mockResolvedValue(true);
    mockHasString.mockResolvedValue(false);
    mockHasImage.mockResolvedValue(true);

    await expect(localClipboard.getClipboardContent()).resolves.toBeNull();
    expect(mockSaveImage).not.toHaveBeenCalled();
  });

  it('is dropped when the sensitivity check itself fails', async () => {
    mockNativeSensitive.mockRejectedValue(new Error('no clipboard access'));
    mockGetString.mockResolvedValue('hunter2');

    await expect(localClipboard.getClipboardContent()).resolves.toBeNull();
  });

  it('is detected through Shizuku when Shizuku clipboard access is enabled', async () => {
    mockGetConfig.mockResolvedValue({ enableShizukuClipboard: true });
    mockShizukuSensitive.mockResolvedValue(true);

    await expect(isSensitiveAsync()).resolves.toBe(true);
    expect(mockNativeSensitive).not.toHaveBeenCalled();
  });

  it('is detected through the overlay when Shizuku fails', async () => {
    const release = jest.fn();
    mockGetConfig.mockResolvedValue({ enableShizukuClipboard: true });
    mockShizukuSensitive.mockRejectedValue(new Error('service died'));
    mockAcquireOverlay.mockResolvedValue(release);
    mockOverlaySensitive.mockResolvedValue(true);

    await expect(isSensitiveAsync()).resolves.toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    expect(mockNativeSensitive).not.toHaveBeenCalled();
  });
});
