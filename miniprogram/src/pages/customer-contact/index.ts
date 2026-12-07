import { customerServicePhone, dialCustomerService } from '../../utils/customer-service';
Page({
  data: { phone: customerServicePhone },
  call() { dialCustomerService(); },
});
