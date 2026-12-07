import {request,token,localPreview,onSessionChange} from './session';
export interface SubscriptionPlan{requestId:string;expiresAt:number;templates:{kind:string;id:string;title:string}[]}
export interface ConsentReport{requestId:string;results:Record<string,string>}
// Called synchronously by a user tap, using a plan fetched BEFORE the gesture.
export function chooseSubscriptions(plan:SubscriptionPlan,session:string):Promise<ConsentReport>{
 return new Promise((resolve,reject)=>{
  if(token()!==session||!session||Date.now()>=plan.expiresAt){reject(new Error('订阅请求已过期，请刷新页面'));return;}
  wx.requestSubscribeMessage({tmplIds:plan.templates.map(t=>t.id),success(result){
   if(token()!==session){reject(new Error('登录账号已变化，请重新选择'));return;}
   const values=result as unknown as Record<string,string>;
   if(plan.templates.some(t=>!['accept','reject','ban','filter'].includes(values[t.id]))){reject(new Error('订阅选择未完成，请刷新后重试'));return;}
   const results:Record<string,string>={};for(const template of plan.templates)results[template.id]=values[template.id];
   resolve({requestId:plan.requestId,results});
  },fail(){reject(new Error('微信订阅未完成，不影响下单或查看订单'));}});
 });
}
export async function saveSubscriptions(report:ConsentReport,session:string){if(token()!==session)throw new Error('登录账号已变化');return request('/subscriptions/consent','POST',{...report});}


type ScenarioKind = 'BUS_PURCHASE' | 'BUS_REFUND';
interface ScenarioState {
  session: string;
  kind: ScenarioKind;
  plan?: SubscriptionPlan;
  retryAt: number;
  unsubscribe?: () => void;
}
// Each page instance owns its cache; nothing is persisted or shared between accounts.
const plans = new WeakMap<object, ScenarioState>();
export const scenarioSubscriptions = {
  clear(host: object) {
    plans.get(host)?.unsubscribe?.();
    plans.delete(host);
  },
  async prefetch(host: object, kind: ScenarioKind, current: () => boolean) {
    const session = token();
    if (localPreview() || !session || !current()) return;
    const before = plans.get(host);
    if (before?.session === session && before.kind === kind
      && (before.plan ? before.plan.expiresAt > Date.now() : before.retryAt > Date.now())) return;
    this.clear(host);
    const state: ScenarioState = { session, kind, retryAt: Date.now() + 30000 };
    plans.set(host, state);
    state.unsubscribe = onSessionChange(() => this.clear(host));
    const valid = () => current() && token() === session && plans.get(host) === state;
    try {
      const catalog = await request<{ enabled: boolean }>('/subscriptions/templates');
      if (!valid() || catalog.enabled !== true) return;
      const plan = await request<SubscriptionPlan>('/subscriptions/prepare', 'POST', { kinds: [kind] });
      if (valid() && plan.expiresAt > Date.now() && plan.templates.length === 1 && plan.templates[0].kind === kind) {
        state.plan = plan;
      }
    } catch {
      // Subscription readiness is optional; keep a short retry backoff, never a business error.
      state.plan = undefined;
    }
  },
  consume(host: object, kind: ScenarioKind, session: string, current: () => boolean): Promise<void> | undefined {
    const state = plans.get(host);
    this.clear(host);
    if (!state?.plan || state.session !== session || token() !== session || state.kind !== kind
      || state.plan.expiresAt <= Date.now() || !current()) return;
    // No await before this call: the native prompt runs in the original button tap stack.
    return chooseSubscriptions(state.plan, session).then(report => {
      if (current() && token() === session) {
        void saveSubscriptions(report, session).catch(() => undefined);
      }
    }, () => undefined);
  },
};
