import { cloudConfig } from '../config/cloud';
let initialized = '';
export async function callCloudApi(path: string, method: 'GET' | 'POST' = 'GET', data?: Record<string, unknown>, header: Record<string, string> = {}) {
  if (!cloudConfig.environment || !cloudConfig.service) throw new Error('请先配置云托管环境 ID 和服务名称');
  if (!wx.cloud) throw new Error('当前微信环境不支持云能力');
  if (initialized !== cloudConfig.environment) {
    wx.cloud.init({ env: cloudConfig.environment });
    initialized = cloudConfig.environment;
  }
  return wx.cloud.callContainer({
    config: { env: cloudConfig.environment }, path, method, data, timeout: 10000,
    header: { ...header, 'X-WX-SERVICE': cloudConfig.service },
  });
}
export function checkCloudService() { return callCloudApi('/api/health/live'); }
