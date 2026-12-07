import { ensureSilentWechatLogin } from './utils/session';
App({
  onLaunch() { void ensureSilentWechatLogin(); },
});
