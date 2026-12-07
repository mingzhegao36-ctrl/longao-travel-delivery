const unreadable = '头像无法读取，请重新选择';
const tooLarge = '头像过大，请重新选择';

export async function avatarDataUrl(filePath: string, page: WechatMiniprogram.Page.TrivialInstance): Promise<string> {
  const paths = new Set([filePath]);
  const fs = wx.getFileSystemManager();
  try {
    const info = await new Promise<WechatMiniprogram.GetImageInfoSuccessCallbackResult>((resolve, reject) => {
      wx.getImageInfo({ src: filePath, success: resolve, fail: () => reject(new Error(unreadable)) });
    });
    const side = Math.min(info.width, info.height);
    if (!(side > 0)) throw new Error(unreadable);
    const canvas = wx.createCanvasContext('profileAvatarCanvas', page);
    canvas.clearRect(0, 0, 128, 128);
    canvas.drawImage(filePath, (info.width - side) / 2, (info.height - side) / 2, side, side, 0, 0, 128, 128);
    await new Promise<void>(resolve => canvas.draw(false, () => setTimeout(resolve, 60)));

    for (const size of [128, 96, 80]) {
      const result = await new Promise<WechatMiniprogram.CanvasToTempFilePathSuccessCallbackResult>((resolve, reject) => {
        wx.canvasToTempFilePath({
          canvasId: 'profileAvatarCanvas', width: 128, height: 128,
          destWidth: size, destHeight: size, fileType: 'png', success: resolve, fail: reject,
        }, page);
      });
      paths.add(result.tempFilePath);
      const data = await new Promise<string>((resolve, reject) => {
        fs.readFile({
          filePath: result.tempFilePath, encoding: 'base64',
          success: ({ data }) => typeof data === 'string' && data ? resolve(data) : reject(new Error(unreadable)),
          fail: () => reject(new Error(unreadable)),
        });
      });
      if (data.length <= 98304) return 'data:image/png;base64,' + data;
    }
    throw new Error(tooLarge);
  } catch (error) {
    if (error instanceof Error && (error.message === unreadable || error.message === tooLarge)) throw error;
    throw new Error('头像处理失败，请重新选择');
  } finally {
    for (const path of paths) fs.unlink({ filePath: path, fail: () => undefined });
  }
}
