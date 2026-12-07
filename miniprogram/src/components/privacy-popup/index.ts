import { showPrivacyHost, hidePrivacyHost, settlePrivacy, openPrivacyContract } from '../../utils/privacy-authorization';
Component({
  data: { visible: false },
  lifetimes: {
    attached() { showPrivacyHost(this); },
    detached() { hidePrivacyHost(this); },
  },
  pageLifetimes: {
    show() { showPrivacyHost(this); },
    hide() { hidePrivacyHost(this); },
  },
  methods: {
    agree() { settlePrivacy(this, true); },
    disagree() { settlePrivacy(this, false); },
    openContract() { openPrivacyContract(); },
    contain() { },
  },
});
