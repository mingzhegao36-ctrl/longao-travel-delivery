export const customerServicePhone = '18145134444';

export function dialCustomerService() {
  wx.makePhoneCall({ phoneNumber: customerServicePhone });
}
