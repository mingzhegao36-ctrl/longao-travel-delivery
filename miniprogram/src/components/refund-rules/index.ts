import { dialCustomerService } from '../../utils/customer-service';
import { refundRuleSections, rebookingInstructions } from '../../utils/refund-rules';

Component({
  properties: { mode: String },
  data: { sections: refundRuleSections, rebookingInstructions },
  methods: {
    close() { this.triggerEvent('close'); },
    contact() { dialCustomerService(); },
    contain() {},
  },
});
