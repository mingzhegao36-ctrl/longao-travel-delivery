import { drawTicketQr, qrLayout } from '../../utils/ticket-qr';
import { message, request, token, openLogin } from '../../utils/session';
import { chinaTime } from '../../utils/bus-orders';
import { price } from '../../utils/catalog';
interface Ticket {id:string;name:string;ticketType:string;unitFareFen:number;state:string;checkedAt?:string;qr:null|{size:number;data:number[]}}
interface Result {
  tickets: Ticket[];
  routeName: string;
  fromName: string;
  toName: string;
  departureAt: string;
  message: string;
  dataMode?: string;
  checkInEnabled?: boolean;
}
Page({
  orderId:'', epoch:0,
  data:{loading:false,missingOrder:false,needsLogin:false,error:'',result:null as Result|null,selected:null as Ticket|null,labels:[] as string[],index:0,departure:'',amount:'',canvasSize:240},
  onLoad(options:Record<string,string|undefined>){this.orderId=options.id||'';},
  onShow(){void this.load();},
  onHide(){this.epoch++;this.setData({result:null,selected:null,labels:[],departure:'',amount:'',loading:false});},
  onUnload(){this.onHide();},
  login(){openLogin();},
  async load() {
    const epoch = ++this.epoch;
    const started = token();
    const missingOrder = !this.orderId.trim();
    this.setData({
      loading: !missingOrder,
      missingOrder,
      error: missingOrder ? '请从订单中查看车票' : '',
      result: null,
      selected: null,
      labels: [],
      departure: '',
      amount: '',
      needsLogin: !started && !missingOrder,
    });
    if (missingOrder || !started) {
      this.setData({ loading: false });
      return;
    }
    try {
      // Restore tickets for paid orders from an earlier build, using the server's trusted receipt.
      await request(`/orders/bus/${encodeURIComponent(this.orderId)}/recover`, 'POST');
      if (epoch !== this.epoch || started !== token()) return;
      const result = await request<Result>(`/orders/bus/${encodeURIComponent(this.orderId)}/tickets`);
      if (epoch !== this.epoch || started !== token()) return;
      this.setData({
        result,
        labels: result.tickets.map(ticket =>
          `${ticket.name} · ${ticket.ticketType === 'CHILD_HALF' ? '儿童半价' : '成人票'}`),
        departure: chinaTime(result.departureAt),
        index: 0,
      });
      this.select(0);
    } catch (error) {
      if (epoch === this.epoch && (started === token() || !token())) {
        this.setData({ error: message(error), needsLogin: !token() });
      }
    } finally {
      if (epoch === this.epoch) this.setData({ loading: false });
    }
  },
  orders() {
    wx.switchTab({ url: '/pages/orders/index' });
  },
  pick(e:WechatMiniprogram.PickerChange){this.select(Number(e.detail.value));},
  select(index:number){
    const selected=this.data.result?.tickets[index]||null,epoch=this.epoch,started=token();
    const layout = selected?.qr ? qrLayout(selected.qr, 240) : null;
    this.setData({ selected, index, amount: selected ? price(selected.unitFareFen) : '', canvasSize: layout?.pixels || 0 }, () => {
      if (epoch !== this.epoch || started !== token() || this.data.selected?.id !== selected?.id || !selected?.qr || !layout) return;
      drawTicketQr(wx.createCanvasContext('ticketCode', this), selected.qr, layout.scale);
    });
  },
});
